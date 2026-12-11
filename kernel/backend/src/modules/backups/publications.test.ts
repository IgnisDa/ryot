import { expect } from "bun:test";

import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { pluginPackageKey } from "@ryot-io/contract/modules/plugins/references";
import { PluginId } from "@ryot-io/contract/schema/brands";
import { fixtureManifest, testPluginPackageId } from "@ryot-io/contract/testing";
import {
	CLIENT_RUNTIME_ARTIFACT_NAME,
	type ClientArtifact,
	clientArtifactFile,
	clientRuntimeArtifactMetadata,
} from "@ryot-io/plugin-client-contract";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Stream } from "effect";

import { pluginRoutePublicationComposition } from "#modules/pages/preparation/fixtures.test-support";
import { fixtureClientArtifact } from "#modules/plugins/source.test-support";

import type { ValidatedArchiveBinary } from "./archive/archive";
import { archiveError } from "./archive/error";
import {
	checkPublishedComposition,
	describeClientArtifact,
	readPublicationComposition,
} from "./publications";

const text = (value: string) => new TextEncoder().encode(value);
const bootstrap = clientArtifactFile({
	path: "bootstrap.js",
	bytes: text("export {};"),
	contentType: "text/javascript; charset=utf-8",
});
const runtime = {
	...clientRuntimeArtifactMetadata(CLIENT_RUNTIME_ARTIFACT_NAME, [bootstrap]),
	files: [bootstrap],
};
const client = {
	homeView: null,
	routes: { "/": "home" },
	exports: {
		home: {
			kind: "page" as const,
			entry: "client/home.tsx",
			settingsSchema: { fields: {} },
			automaticEntityPresentations: false,
		},
	},
};

const plugin = (name: string, dependencies: PluginManifest["dependencies"] = {}) => {
	const packageId = testPluginPackageId();
	const fixture = fixtureManifest(packageId);
	const manifest = { ...fixture, client, dependencies };
	const artifact = fixtureClientArtifact(packageId, client);
	return {
		manifest,
		artifact,
		reference: { packageId, scope: "user" as const },
		graph: {
			packageId,
			isHidden: false,
			id: `${name}-id`,
			clientImports: [],
			scope: "user" as const,
			health: "ready" as const,
			contentHash: `${name}-source`,
			clientArtifactHash: artifact.hash,
			pluginRevisionId: `${name}-revision`,
			manifest: { ...manifest, metadata: { name: fixture.metadata.name } },
		},
	};
};

const blobs = (artifacts: readonly ClientArtifact[]) =>
	new Map<string, ValidatedArchiveBinary>(
		artifacts.flatMap(({ files }) =>
			files.map(({ contents }) => {
				const sha256 = sha256Hex(contents);
				return [
					sha256,
					{
						sha256,
						filePath: "",
						path: `blobs/${sha256}`,
						size: contents.byteLength,
						stream: Stream.make(contents),
						contentType: "application/octet-stream",
					},
				] as const;
			}),
		),
	);

const snapshotOf = Effect.fn(function* (
	published: ReturnType<typeof plugin>,
	artifacts: readonly ClientArtifact[],
) {
	const composition = yield* pluginRoutePublicationComposition(
		published.graph,
		"home",
		runtime.hash,
	);
	return {
		settings: {},
		arguments: {},
		result: { data: {} },
		composition: { ...composition, artifacts: artifacts.map(describeClientArtifact) },
	};
});

it.effect(
	"restores only client artifacts whose contents match their hash",
	() =>
		Effect.gen(function* () {
			const board = plugin("board");
			const restored = yield* readPublicationComposition(
				yield* snapshotOf(board, [board.artifact, runtime]),
				blobs([board.artifact, runtime]),
			);
			expect(restored.map(({ hash }) => hash).sort()).toEqual(
				[board.artifact.hash, runtime.hash].sort(),
			);
			const forged = {
				...board.artifact,
				files: board.artifact.files.map((file) =>
					file.name === "module.js" ? { ...file, contents: text("alert(1);") } : file,
				),
			};
			const forgedRuntime = { ...runtime, files: [{ ...bootstrap, contents: text("alert(1);") }] };
			for (const artifacts of [
				[forged, runtime],
				[board.artifact, forgedRuntime],
			]) {
				assertExitFails(
					yield* Effect.exit(
						readPublicationComposition(yield* snapshotOf(board, artifacts), blobs(artifacts)),
					),
					archiveError("checksum_mismatch", "Client artifact hash mismatch", "publications.ndjson"),
				);
			}
		}),
	testTimeout,
);

it.effect(
	"accepts a plugin route snapshot composing only the published plugin and its dependencies",
	() =>
		Effect.gen(function* () {
			const lib = plugin("lib");
			const notes = plugin("notes");
			const board = plugin("board", { lib: lib.reference });
			const manifests = new Map(
				[board, lib, notes].map(({ manifest, reference }) => [
					pluginPackageKey(reference),
					manifest,
				]),
			);
			const snapshot = yield* snapshotOf(lib, []);
			const [published] = snapshot.composition.identity.contributors;
			assert(published?.kind === "plugin");
			const contributor = ({ graph, reference }: ReturnType<typeof plugin>) => ({
				...published,
				...reference,
				pluginId: PluginId.make(graph.id),
			});
			const check = (...contributors: ReadonlyArray<ReturnType<typeof plugin>>) =>
				Effect.exit(
					checkPublishedComposition(
						{
							definition: {
								arguments: {},
								mode: "snapshot",
								visitorParameters: [],
								page: { path: "/", kind: "plugin-route", ...board.reference },
							},
							snapshot: {
								...snapshot,
								composition: {
									...snapshot.composition,
									identity: {
										...snapshot.composition.identity,
										contributors: contributors.map(contributor),
									},
								},
							},
						},
						manifests,
					),
				);
			const refused = archiveError(
				"invalid_entry",
				"Backup publication composition does not match its plugin",
			);
			expect((yield* check(board, lib))._tag).toBe("Success");
			assertExitFails(yield* check(board, lib, notes), refused);
			assertExitFails(yield* check(lib), refused);
		}),
	testTimeout,
);
