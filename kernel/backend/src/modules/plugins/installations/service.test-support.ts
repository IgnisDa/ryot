import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { fixtureManifest, manifestCatalogs } from "@ryot-io/contract/testing";
import { writePluginArchive } from "@ryot-io/plugin-archive";
import { pluginSourceHash } from "@ryot-io/plugin-archive/source";
import { assert } from "@ryot-io/testing/assert";
import { Effect, Layer, Stream } from "effect";

import { AuthRepository } from "#modules/accounts/auth/repository";
import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { UploadIntentsService } from "#modules/assets/uploads/intents";
import { FoldMarks } from "#modules/derived-values/marks";
import { NotificationAdmissionsLive } from "#modules/notifications/layer";
import { NotificationSourcePolicy } from "#modules/notifications/source-policy";
import { relationshipChangeSetsLayer } from "#modules/relationships/lifecycle.test-support";
import { SandboxWorkflowReferenceRepository } from "#modules/scripts/registry/workflow-references";
import { entitlementsLayer } from "#platform/entitlements.test-support";
import { JobQueue } from "#platform/jobs/queue";

import { PluginPendingActivationRepository } from "../activations/repository";
import { PluginActivationRetirements } from "../activations/retirements";
import { PluginSourceBuilder } from "../builds/builder";
import { PluginCatalogInvalidator } from "../catalog/events";
import { PluginSavedViewReferences } from "../catalog/saved-view-references";
import { PluginIngestionLock } from "../packages/ingestion-lock";
import { PluginIngestionRetirement } from "../packages/ingestion-retirement";
import { PluginRevisionActivation } from "../packages/revision-activation";
import { revisionDatabaseLayer } from "../packages/revision.test-support";
import { SystemPlugins } from "../packages/system";
import type { BuiltPluginPackage } from "../packages/types";
import { PluginPublishers } from "../publishers/service";
import { recordedAsBuilt } from "../source.test-support";
import { PluginWorkspaceRepository } from "../workspaces/repository";
import { PluginHomeSavedViewReferences } from "./home-saved-view-references";
import { PluginInstallationLifecycleDispatcher } from "./job";
import { PluginInstallationService } from "./service";

const manifestEntry = "manifest/plugin.ts";

/**
 * Uploads of built packages: `upload` registers a manifest's package, named `name`, with any
 * compiled scripts and client in `built`, under a new token whose archive's source names it, so the
 * builder returns that package for it. `uploadArchive` stores an archive as it is, such as an export
 * of an uploaded package.
 */
export const recordedUploads = (name: string) => {
	const packages = new Map<string, BuiltPluginPackage>();
	const archives = new Map<string, Uint8Array>();
	const filesFor = (token: string) => {
		const pluginPackage = packages.get(token);
		assert(pluginPackage);
		return pluginPackage.source.files;
	};
	const upload = (
		manifest: PluginManifest,
		built: Partial<Pick<BuiltPluginPackage, "compiledClient" | "compiledScripts">> = {},
	) => {
		const token = `upload-${packages.size}`;
		const files = { [manifestEntry]: new TextEncoder().encode(token) };
		packages.set(token, {
			...recordedAsBuilt({
				manifest,
				compiledScripts: [],
				catalogs: manifestCatalogs(manifest, { "test.fixture": name }),
				...built,
			}),
			source: { files, hash: pluginSourceHash(files) },
		});
		return token;
	};
	const uploadArchive = (archive: Uint8Array) => {
		const token = `archive-${archives.size}`;
		archives.set(token, archive);
		return token;
	};
	const layer = Layer.mergeAll(
		Layer.succeed(
			PluginSourceBuilder,
			PluginSourceBuilder.of({
				build: ({ tree }) => {
					const pluginPackage = packages.get(new TextDecoder().decode(tree[manifestEntry]));
					assert(pluginPackage);
					return Effect.succeed({ warnings: [], pluginPackage, dependencySources: [] });
				},
			}),
		),
		Layer.mock(UploadIntentsService)({
			deleteTemporaryUpload: () => Effect.void,
			storeTemporaryDerivative: () => Effect.void,
			readTemporaryUpload: (token) =>
				Effect.succeed({
					derivative: null,
					fileName: "plugin.zip",
					locator: { key: token, type: "local" as const },
				}),
			claimTemporaryUpload: (token) =>
				Effect.succeed({
					intentId: token,
					derivative: null,
					fileName: "plugin.zip",
					resolvedPath: "/tmp/plugin.zip",
					leaseExpiresAt: "2026-08-27T00:00:00.000Z",
					locator: { key: token, type: "local" as const },
				}),
		}),
		Layer.mock(ObjectStorageService)({
			openObject: (locator) =>
				Effect.succeed(
					Stream.make(
						archives.get(locator.key) ??
							writePluginArchive({
								source: filesFor(locator.key),
								ryotRelease: fixtureManifest().ryotRelease,
							}),
					),
				),
		}),
	);
	return { layer, upload, uploadArchive };
};

/** Retirements for a service whose tests activate nothing that rewrites stored rows. */
export const unavailableActivationRetirements = Layer.succeed(PluginActivationRetirements, {
	commit: () => Effect.die("These tests activate nothing that rewrites stored rows"),
});

/**
 * The installation service, with the services it uses, over the caller's builder, upload storage and
 * activation retirements. Revision activation replays nothing, and lifecycle dispatch is recorded
 * nowhere.
 */
const pluginServiceLayer = <E, R, RetirementsError, RetirementsRequirement>(
	uploads: Layer.Layer<PluginSourceBuilder | UploadIntentsService | ObjectStorageService, E, R>,
	retirements: Layer.Layer<PluginActivationRetirements, RetirementsError, RetirementsRequirement>,
) =>
	PluginInstallationService.layer.pipe(
		Layer.provideMerge(PluginPublishers.layer.pipe(Layer.provide(AuthRepository.layer))),
		Layer.provideMerge(
			PluginIngestionLock.layer.pipe(
				Layer.provide(Layer.succeed(PluginRevisionActivation, { activated: () => Effect.void })),
			),
		),
		Layer.provideMerge(
			Layer.mergeAll(
				uploads,
				retirements,
				JobQueue.layer,
				FoldMarks.layer,
				entitlementsLayer(["pro"]),
				PluginCatalogInvalidator.layer,
				PluginPendingActivationRepository.layer,
				PluginWorkspaceRepository.layer,
				PluginInstallationLifecycleDispatcher.layer,
				Layer.effect(PluginSavedViewReferences, PluginSavedViewReferences.make),
				Layer.succeed(PluginIngestionRetirement, { retire: () => Effect.void }),
				Layer.succeed(SystemPlugins, { sources: [], packageIds: new Set<PluginPackageId>() }),
				NotificationAdmissionsLive.pipe(
					Layer.provide(
						Layer.merge(
							JobQueue.layer,
							Layer.succeed(NotificationSourcePolicy, { authorize: () => Effect.succeed(true) }),
						),
					),
				),
			),
		),
	);

/** The installation service over a fresh database schema, activating nothing that rewrites rows. */
export const privatePluginServiceLayer = <E, R>(
	uploads: Layer.Layer<PluginSourceBuilder | UploadIntentsService | ObjectStorageService, E, R>,
) =>
	pluginServiceLayer(uploads, unavailableActivationRetirements).pipe(
		Layer.provideMerge(revisionDatabaseLayer),
	);

/**
 * The installation service over a fresh database with `ChangeSets`, whose activations rewrite stored
 * rows through `retirements`.
 */
export const retiringPluginServiceLayer = <E, R, RetirementsError, RetirementsRequirement>(
	uploads: Layer.Layer<PluginSourceBuilder | UploadIntentsService | ObjectStorageService, E, R>,
	retirements: Layer.Layer<PluginActivationRetirements, RetirementsError, RetirementsRequirement>,
) =>
	pluginServiceLayer(uploads, retirements).pipe(
		Layer.provideMerge(
			Layer.merge(SandboxWorkflowReferenceRepository.layer, PluginHomeSavedViewReferences.layer),
		),
		Layer.provideMerge(relationshipChangeSetsLayer()),
	);
