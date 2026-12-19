import { expect } from "bun:test";

import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { UserId } from "@ryot-io/contract/schema/brands";
import { fixtureManifest, manifestCatalogs, testPluginPackageId } from "@ryot-io/contract/testing";
import { writePluginArchive } from "@ryot-io/plugin-archive";
import { pluginSourceHash, type PluginSourceTree } from "@ryot-io/plugin-archive/source";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Effect, Layer, Stream } from "effect";

import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { UploadIntentsService } from "#modules/assets/uploads/intents";
import { ServerRelease } from "#platform/build-info";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { PluginSourceBuilder } from "../builds/builder";
import { PluginRepository } from "../packages/repository";
import { installRevisionPackage, revisionPackage } from "../packages/revision.test-support";
import { recordedAsBuilt } from "../source.test-support";
import { activeDependencyRevision } from "../sources/service";
import { PluginInstallationService } from "./service";
import { privatePluginServiceLayer } from "./service.test-support";

const owner = UserId.make("owner");
const manifestEntry = "manifest/plugin.ts";
const library = { scope: "system", packageId: testPluginPackageId() } as const;

const manifests = new Map<string, PluginManifest>();
const sources = new Map<string, PluginSourceTree>();
const derivatives = new Map<string, { key: string; bytes: Uint8Array }>();
let builds = 0;

const derivativeLocator = (token: string) => ({
	type: "local" as const,
	key: `${token}.derivative`,
});

const temporaryUpload = (token: string) => {
	const derivative = derivatives.get(token);
	return {
		fileName: "plugin.zip",
		locator: { key: token, type: "local" as const },
		derivative:
			derivative === undefined ? null : { key: derivative.key, locator: derivativeLocator(token) },
	};
};

/**
 * Uploads that keep what the server derives from them until they are deleted, built for the
 * fixture's release by a builder that counts its builds and types each upload against the library's
 * active revision.
 */
const uploadsLayer = Layer.mergeAll(
	Layer.succeed(ServerRelease, fixtureManifest().ryotRelease),
	Layer.effect(
		PluginSourceBuilder,
		Effect.gen(function* () {
			const plugins = yield* PluginRepository;
			return PluginSourceBuilder.of({
				build: ({ tree }) =>
					Effect.gen(function* () {
						builds += 1;
						const manifest = manifests.get(new TextDecoder().decode(tree[manifestEntry]));
						assert(manifest);
						const revision = yield* activeDependencyRevision(plugins, owner, library);
						assert(revision);
						return {
							warnings: [],
							dependencySources: [{ ...library, sourceHash: revision.sourceHash }],
							pluginPackage: recordedAsBuilt({
								manifest,
								compiledScripts: [],
								catalogs: manifestCatalogs(manifest),
							}),
						};
					}).pipe(Effect.orDie),
			});
		}),
	),
	Layer.mock(UploadIntentsService)({
		readTemporaryUpload: (token) => Effect.sync(() => temporaryUpload(token)),
		deleteTemporaryUpload: (token) => Effect.sync(() => void derivatives.delete(token)),
		storeTemporaryDerivative: (token, _userId, key, bytes) =>
			Effect.sync(() => void derivatives.set(token, { key, bytes })),
		claimTemporaryUpload: (token) =>
			Effect.sync(() => ({
				...temporaryUpload(token),
				intentId: token,
				resolvedPath: "/tmp/plugin.zip",
				leaseExpiresAt: "2026-08-27T00:00:00.000Z",
			})),
	}),
	Layer.mock(ObjectStorageService)({
		openObject: ({ key }) =>
			Effect.sync(() => {
				const derivative = derivatives.get(key.replace(/\.derivative$/, ""));
				if (key.endsWith(".derivative") && derivative !== undefined) {
					return Stream.make(derivative.bytes);
				}
				const source = sources.get(key);
				assert(source);
				return Stream.make(
					writePluginArchive({ source, ryotRelease: fixtureManifest().ryotRelease }),
				);
			}),
	}),
);

const upload = (manifest: PluginManifest) => {
	const token = `upload-${sources.size}`;
	manifests.set(token, manifest);
	sources.set(token, { [manifestEntry]: new TextEncoder().encode(token) });
	return token;
};

const manifest = (packageId: PluginManifest["metadata"]["packageId"], version: string) => {
	const fixture = fixtureManifest(packageId);
	return {
		...fixture,
		hooks: [],
		scripts: [],
		entitySchemas: [],
		signalSchemas: [],
		relationshipSchemas: [],
		metadata: { ...fixture.metadata, version },
	};
};

const activateLibrary = (version: string) => {
	const files = {
		"backend/library.ts": new TextEncoder().encode(`export const v = "${version}";\n`),
	};
	return installRevisionPackage({
		...revisionPackage("library", version, undefined, library.packageId),
		source: { files, hash: pluginSourceHash(files) },
	});
};

const activeContentHash = (pluginId: string) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const [revision] = yield* session.run((db) =>
			db
				.select({ contentHash: tables.pluginRevision.contentHash })
				.from(tables.plugin)
				.innerJoin(
					tables.pluginRevision,
					eq(tables.pluginRevision.id, tables.plugin.activeRevisionId),
				)
				.where(eq(tables.plugin.id, pluginId)),
		);
		assert(revision);
		return revision.contentHash;
	});

/**
 * Inspects an upload and updates the installation from it, approving what the inspection showed,
 * after running `between`; returns how many builds the update made.
 */
const inspectThenUpdate = <E, R>(
	installed: { readonly id: string; readonly pluginId: string },
	token: string,
	between: Effect.Effect<unknown, E, R>,
) =>
	Effect.gen(function* () {
		const service = yield* PluginInstallationService;
		const { review } = yield* service.inspectPrivatePlugin({
			userId: owner,
			uploadToken: token,
			installationId: installed.id,
		});
		yield* between;
		const inspectedBuilds = builds;
		const contentHash = yield* activeContentHash(installed.pluginId);
		yield* service.updatePrivatePlugin({
			contentHash,
			userId: owner,
			approver: true,
			uploadToken: token,
			installationId: installed.id,
			approved: { impact: review.impact, changes: review.changes },
		});
		expect(yield* activeContentHash(installed.pluginId)).not.toBe(contentHash);
		return builds - inspectedBuilds;
	});

/** Installs a new plugin from an upload it never inspected, which builds it. */
const installUninspected = (packageId: PluginManifest["metadata"]["packageId"]) =>
	Effect.gen(function* () {
		const service = yield* PluginInstallationService;
		const installed = yield* service.installPrivatePlugin({
			config: {},
			userId: owner,
			approver: true,
			uploadToken: upload(manifest(packageId, "1.0.0")),
		});
		assert(installed.status === "active");
		return installed;
	});

layer(privatePluginServiceLayer(uploadsLayer))("plugin upload builds", (it) => {
	it.effect(
		"updates from the build an upload's inspection kept",
		() =>
			Effect.gen(function* () {
				yield* activateLibrary("v1");
				const packageId = testPluginPackageId();
				const installed = yield* installUninspected(packageId);
				const before = builds;
				expect(
					yield* inspectThenUpdate(installed, upload(manifest(packageId, "2.0.0")), Effect.void),
				).toBe(0);
				expect(builds - before).toBe(1);
			}),
		testTimeout,
	);

	it.effect(
		"rebuilds an inspected upload when a dependency changed before its update",
		() =>
			Effect.gen(function* () {
				yield* activateLibrary("v2");
				const packageId = testPluginPackageId();
				const installed = yield* installUninspected(packageId);
				const before = builds;
				expect(
					yield* inspectThenUpdate(
						installed,
						upload(manifest(packageId, "2.0.0")),
						activateLibrary("v3"),
					),
				).toBe(1);
				expect(builds - before).toBe(2);
			}),
		testTimeout,
	);
});
