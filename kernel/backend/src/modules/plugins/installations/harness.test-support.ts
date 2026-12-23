import { DbError } from "@ryot-io/contract/errors";
import { UploadBadRequest } from "@ryot-io/contract/modules/assets/schemas";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { PluginPackageId, UserId } from "@ryot-io/contract/schema/brands";
import type { Entitlements } from "@ryot-io/contract/schema/entitlement";
import { fixtureManifest, manifestCatalogs, testPluginPackageId } from "@ryot-io/contract/testing";
import { validateDefinitionSet } from "@ryot-io/definitions/definition-set";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import type { PluginArchivePackage } from "@ryot-io/plugin-archive";
import { pluginSourceHash } from "@ryot-io/plugin-archive/source";
import { PluginBuildFailure, PluginBuildUnavailable } from "@ryot-io/plugin-build/diagnostics";
import { assert } from "@ryot-io/testing/assert";
import { Cause, Context, Effect, Exit, Layer, Option, Ref, Result, Stream } from "effect";

import { unexpected } from "#lib/domain/logged-rejection";
import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { UploadIntentsService } from "#modules/assets/uploads/intents";
import { DefinitionRepository } from "#modules/definitions/repository";
import { FoldMarks } from "#modules/derived-values/marks";
import { NotificationAdmissions } from "#modules/notifications/admission";
import { fixturePluginSource } from "#modules/plugins/source.test-support";
import { SandboxWorkflowReferenceRepository } from "#modules/scripts/registry/workflow-references";
import { DatabaseSession } from "#platform/db/session";
import { entitlementsLayer } from "#platform/entitlements.test-support";
import { JobQueue } from "#platform/jobs/queue";
import { missingObject } from "#platform/storage/errors";

import { PluginPendingActivationRepository } from "../activations/repository";
import { PluginSourceBuilder } from "../builds/builder";
import { PluginCatalogInvalidator } from "../catalog/events";
import { PluginDraftRepository } from "../drafts/repository";
import { PluginIngestionLock } from "../packages/ingestion-lock";
import { PluginIngestionRetirement } from "../packages/ingestion-retirement";
import { pluginContentHash } from "../packages/pipeline";
import { PluginRepository, type UnreadablePrivatePlugin } from "../packages/repository";
import { PluginRevisionActivation } from "../packages/revision-activation";
import { SystemPlugins } from "../packages/system";
import type { StoredPlugin } from "../packages/types";
import { decodeRetainedManifest } from "../packages/validation";
import { PluginPublishers } from "../publishers/service";
import { PluginInstallationLifecycleDispatcher } from "./job";
import { type PluginInstallationHydratedState, PluginInstallationRepository } from "./repository";
import { PluginInstallationService } from "./service";

export const userId = UserId.make("user-1");

export const failureOf = (exit: Exit.Exit<unknown, unknown>) => {
	assert(Exit.isFailure(exit));
	return Option.getOrThrow(Cause.findErrorOption(exit.cause));
};

export const privateManifest = (overrides: Partial<PluginManifest> = {}): PluginManifest => ({
	...fixtureManifest(),
	hooks: [],
	scripts: [],
	entitySchemas: [],
	signalSchemas: [],
	relationshipSchemas: [],
	metadata: {
		...fixtureManifest().metadata,
		name: { key: "test.private" },
		packageId: PluginPackageId.make("test/private-fixture"),
	},
	...overrides,
});

export const storedPrivatePlugin = (manifest: PluginManifest): StoredPlugin => ({
	manifest,
	scripts: [],
	scope: "user",
	ownerId: userId,
	status: "active",
	packageId: manifest.metadata.packageId,
	id: `${manifest.metadata.packageId}-plugin-id`,
	activationId: `${manifest.metadata.packageId}-activation`,
	contentHash: pluginContentHash(
		fixturePluginSource.hash,
		manifest,
		manifestCatalogs(manifest),
		[],
	),
});

export const installationRow = (
	overrides: { pluginId: string } & Partial<PluginInstallationHydratedState>,
): PluginInstallationHydratedState => ({
	userId,
	config: {},
	sortOrder: 0,
	health: "ready",
	isHidden: false,
	userSettings: {},
	healthReason: null,
	isInitialized: true,
	uninstalledAt: null,
	pluginScope: "user",
	createdAt: new Date(),
	updatedAt: new Date(),
	incompatibilityReason: null,
	activeConfigRevisionId: null,
	id: `${overrides.pluginId}-installation`,
	packageId: privateManifest().metadata.packageId,
	...overrides,
});

type PersistedPlugin = {
	readonly plugin: StoredPlugin["manifest"];
	readonly identity: Record<string, unknown>;
};

type Recordings = {
	readonly removed: ReadonlyArray<string>;
	readonly dispatched: ReadonlyArray<string>;
	readonly queuedJobs: ReadonlyArray<string>;
	readonly foldChecks: ReadonlyArray<string>;
	readonly deactivated: ReadonlyArray<string>;
	readonly invalidatedAll: ReadonlyArray<void>;
	readonly deletedUploads: ReadonlyArray<string>;
	readonly retirementEvents: ReadonlyArray<string>;
	readonly invalidatedUsers: ReadonlyArray<UserId>;
	readonly integrationFences: ReadonlyArray<unknown>;
	readonly persisted: ReadonlyArray<PersistedPlugin>;
	readonly created: ReadonlyArray<Record<string, unknown>>;
	readonly updated: ReadonlyArray<Record<string, unknown>>;
	readonly clearedPendingActivations: ReadonlyArray<string>;
	readonly healthUpdates: ReadonlyArray<Record<string, unknown>>;
	readonly claimedUploads: ReadonlyArray<Record<string, unknown>>;
	readonly artifactReadScopes: ReadonlyArray<"root" | "transaction">;
	readonly pendingActivations: ReadonlyArray<Record<string, unknown>>;
	readonly activationRotations: ReadonlyArray<
		Parameters<PluginRepository["Service"]["rotatePrivateActivation"]>[0]
	>;
	readonly lifecycleDispatches: ReadonlyArray<
		Parameters<PluginInstallationLifecycleDispatcher["Service"]["dispatch"]>[0]
	>;
	readonly builds: ReadonlyArray<
		{ readonly sourceHash: string } & Omit<
			Parameters<PluginSourceBuilder["Service"]["build"]>[0],
			"tree"
		>
	>;
};

const emptyRecordings: Recordings = {
	builds: [],
	removed: [],
	created: [],
	updated: [],
	persisted: [],
	dispatched: [],
	queuedJobs: [],
	foldChecks: [],
	deactivated: [],
	healthUpdates: [],
	invalidatedAll: [],
	deletedUploads: [],
	claimedUploads: [],
	retirementEvents: [],
	invalidatedUsers: [],
	integrationFences: [],
	artifactReadScopes: [],
	pendingActivations: [],
	activationRotations: [],
	lifecycleDispatches: [],
	clearedPendingActivations: [],
};

export type FakeInstallationOptions = {
	readonly dispatchFails?: boolean;
	readonly openUploadFails?: boolean;
	readonly cleanupFailsOnce?: boolean;
	readonly claimUploadFails?: boolean;
	readonly entitlements?: Entitlements;
	readonly deleteUploadFails?: boolean;
	readonly missingUpdateState?: boolean;
	readonly hasEntityReferences?: boolean;
	readonly activeRevisionChanged?: boolean;
	readonly hasWorkflowReferences?: boolean;
	readonly hasDefinitionReferences?: boolean;
	readonly hasIntegrationReferences?: boolean;
	readonly pendingLifecycle?: ReadonlyArray<string>;
	readonly dispatchFailsFor?: ReadonlyArray<string>;
	readonly currentPrivatePluginOnLock?: StoredPlugin;
	readonly systemPlugins?: ReadonlyArray<StoredPlugin>;
	readonly systemPackageIdAddedOnLock?: PluginPackageId;
	readonly privatePlugins?: ReadonlyArray<StoredPlugin>;
	readonly reservedPackageIds?: ReadonlySet<PluginPackageId>;
	readonly archiveBytes?: Uint8Array | Effect.Effect<Uint8Array>;
	readonly retainedManifests?: Readonly<Record<string, unknown>>;
	readonly currentInstallationOnLock?: PluginInstallationHydratedState;
	readonly installations?: ReadonlyArray<PluginInstallationHydratedState>;
	readonly built?: PluginBuildFailure | PluginArchivePackage | PluginBuildUnavailable;
	readonly retainedArtifacts?: Pick<
		Effect.Success<ReturnType<PluginRepository["Service"]["listCompiledPackageArtifacts"]>>,
		"catalogs" | "compiledScripts"
	>;
};

export class FakeInstallationDependencies extends Context.Service<
	FakeInstallationDependencies,
	{ readonly [Key in keyof Recordings]: Effect.Effect<Recordings[Key]> } & {
		readonly loadSystemPlugin: (plugin: StoredPlugin) => Effect.Effect<void>;
	}
>()(
	"@ryot-io/kernel-backend/modules/plugins/installations/harness.test-support/FakeInstallationDependencies",
) {}

const record = <Key extends keyof Recordings>(
	recordings: Ref.Ref<Recordings>,
	key: Key,
	value: Recordings[Key][number],
) => Ref.update(recordings, (current) => ({ ...current, [key]: [...current[key], value] }));

export const installationLayer = (options: FakeInstallationOptions = {}) => {
	const retainedPlugin = (plugin: StoredPlugin) =>
		Effect.map(
			Effect.result(
				options.retainedManifests?.[plugin.id] === undefined
					? Effect.succeed(plugin.manifest)
					: decodeRetainedManifest(options.retainedManifests[plugin.id], plugin.id),
			),
			(decoded): StoredPlugin | UnreadablePrivatePlugin =>
				Result.isSuccess(decoded)
					? plugin
					: {
							id: plugin.id,
							scope: "user",
							ownerId: userId,
							status: plugin.status,
							packageId: plugin.packageId,
							unreadable: decoded.failure,
							contentHash: plugin.contentHash,
							activationId: plugin.activationId,
						},
		);
	let cleanupInterrupted = false;
	const installations = options.installations ?? [];
	const privatePlugins = options.privatePlugins ?? [];
	const applyStateUpdate = (
		values: Parameters<PluginInstallationRepository["Service"]["updateState"]>[0],
	) => {
		const current = installations.find((row) => row.id === values.id);
		if (!current || options.missingUpdateState) {
			return undefined;
		}
		const needsConfiguration = current.health === "needs-configuration";
		return {
			...current,
			...values,
			healthReason: needsConfiguration ? null : current.healthReason,
			health: needsConfiguration ? ("ready" as const) : current.health,
		};
	};
	return Layer.unwrap(
		Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const ingestionLocked = yield* Ref.make(false);
			const recordings = yield* Ref.make(emptyRecordings);
			const systemPlugins = yield* Ref.make<ReadonlyArray<StoredPlugin>>(
				options.systemPlugins ?? [],
			);
			const read = <Key extends keyof Recordings>(key: Key) =>
				Effect.map(Ref.get(recordings), (current) => current[key]);
			const inspectionLayer = Layer.succeed(FakeInstallationDependencies, {
				builds: read("builds"),
				removed: read("removed"),
				created: read("created"),
				updated: read("updated"),
				persisted: read("persisted"),
				foldChecks: read("foldChecks"),
				dispatched: read("dispatched"),
				queuedJobs: read("queuedJobs"),
				deactivated: read("deactivated"),
				healthUpdates: read("healthUpdates"),
				invalidatedAll: read("invalidatedAll"),
				deletedUploads: read("deletedUploads"),
				claimedUploads: read("claimedUploads"),
				retirementEvents: read("retirementEvents"),
				invalidatedUsers: read("invalidatedUsers"),
				integrationFences: read("integrationFences"),
				artifactReadScopes: read("artifactReadScopes"),
				pendingActivations: read("pendingActivations"),
				activationRotations: read("activationRotations"),
				lifecycleDispatches: read("lifecycleDispatches"),
				clearedPendingActivations: read("clearedPendingActivations"),
				loadSystemPlugin: (plugin) =>
					Ref.update(systemPlugins, (current) => {
						const index = current.findIndex(({ packageId }) => packageId === plugin.packageId);
						return index === -1
							? [...current, plugin]
							: current.map((existing, position) => (position === index ? plugin : existing));
					}),
			});
			const lockIngestion = () => {
				const packageId = options.systemPackageIdAddedOnLock;
				return Ref.set(ingestionLocked, true).pipe(
					Effect.andThen(
						packageId === undefined
							? Effect.void
							: Ref.update(systemPlugins, (plugins) => [
									...plugins,
									systemEntry(
										privateManifest({ metadata: { ...privateManifest().metadata, packageId } }),
									),
								]),
					),
				);
			};
			const findStoredPrivate = (pluginId: string) =>
				Effect.gen(function* () {
					if (
						(yield* Ref.get(ingestionLocked)) &&
						options.currentPrivatePluginOnLock?.id === pluginId
					) {
						return options.currentPrivatePluginOnLock;
					}
					const { persisted } = yield* Ref.get(recordings);
					const saved = persisted.find(
						({ plugin }) => `${plugin.metadata.packageId}-plugin-id` === pluginId,
					);
					return (
						privatePlugins.find(({ id }) => id === pluginId) ??
						(saved ? storedPrivatePlugin(saved.plugin) : null)
					);
				});
			const transactionScope = Effect.map(database.isTransactionActive, (active) =>
				active ? ("transaction" as const) : ("root" as const),
			);
			const dependenciesLayer = Layer.mergeAll(
				Layer.succeed(SystemPlugins, {
					sources: [],
					packageIds: new Set(options.reservedPackageIds ?? []),
				}),
				Layer.succeed(PluginIngestionRetirement, {
					retire: (input) =>
						Effect.gen(function* () {
							yield* Effect.flatMap(transactionScope, (scope) =>
								record(
									recordings,
									"retirementEvents",
									`cleanup:${input.pluginInstallationId}:${scope}`,
								),
							);
							if (options.cleanupFailsOnce && !cleanupInterrupted) {
								cleanupInterrupted = true;
								return yield* new DbError({ message: "Cleanup interrupted" });
							}
							return yield* Effect.void;
						}),
				}),
				Layer.mock(DefinitionRepository)({
					getGlobalSnapshot: Effect.map(Ref.get(systemPlugins), (plugins) =>
						validateDefinitionSet(kernelDefinitionSource(), [...plugins]),
					),
				}),
				Layer.succeed(PluginCatalogInvalidator, {
					all: record(recordings, "invalidatedAll", undefined),
					user: (ownerId) => record(recordings, "invalidatedUsers", ownerId),
				}),
				Layer.mock(PluginPendingActivationRepository)({
					deleteForPlugin: (pluginId) => record(recordings, "clearedPendingActivations", pluginId),
					upsert: (input) =>
						record(recordings, "pendingActivations", input).pipe(
							Effect.as({
								...input,
								reviewRevision: 0,
								createdAt: new Date(0),
								id: "pending-activation",
							}),
						),
				}),
				Layer.mock(PluginPublishers)({ adopt: () => Effect.void }),
				Layer.mock(PluginDraftRepository)({
					remove: () => Effect.void,
					replaceBuilt: () => Effect.void,
					exists: () => Effect.succeed(false),
					adoptActivatedBuild: () => Effect.void,
				}),
				Layer.mock(NotificationAdmissions)({
					admitWithin: () => Effect.succeed({ id: "pending-activation-notification" }),
				}),
				Layer.mock(PluginRepository)({
					lockIngestion,
					lockIngestionForUser: lockIngestion,
					activateRevision: () => Effect.undefined,
					findActiveClientImports: () => Effect.succeed([]),
					findReferencedRemovedDeclarations: () => Effect.succeed([]),
					deactivate: (pluginId) => record(recordings, "deactivated", pluginId),
					findActiveRevisionId: (pluginId) => Effect.succeed(`${pluginId}-revision`),
					listPrivatePluginIds: () => Effect.succeed(privatePlugins.map(({ id }) => id)),
					hasEntityReferences: () => Effect.succeed(options.hasEntityReferences ?? false),
					hasDefinitionReferences: () => Effect.succeed(options.hasDefinitionReferences ?? false),
					listActiveSystemPlugins: () =>
						Effect.map(Ref.get(systemPlugins), (plugins) => [...plugins]),
					findPrivateByPackageIdForUser: (packageId) =>
						Effect.succeed(privatePlugins.find((plugin) => plugin.packageId === packageId) ?? null),
					rotatePrivateActivation: (input) =>
						record(recordings, "activationRotations", input).pipe(
							Effect.as("recovered-activation"),
						),
					hasIntegrationReferences: (fence) =>
						record(recordings, "integrationFences", fence).pipe(
							Effect.as(options.hasIntegrationReferences ?? false),
						),
					findActiveSystemPluginById: (id) =>
						Effect.map(
							Ref.get(systemPlugins),
							(plugins) => plugins.find((plugin) => plugin.id === id) ?? null,
						),
					findPrivateTargetForUser: (pluginId) =>
						Effect.flatMap(findStoredPrivate(pluginId), (plugin) =>
							plugin ? retainedPlugin(plugin) : Effect.succeed(null),
						),
					findActiveRetainedManifest: (pluginId) =>
						Effect.succeed(
							options.retainedManifests?.[pluginId] ??
								privatePlugins.find(({ id }) => id === pluginId)?.manifest,
						),
					findActiveSystemPluginByPackageId: (packageId) =>
						Effect.map(
							Ref.get(systemPlugins),
							(plugins) => plugins.find((plugin) => plugin.packageId === packageId) ?? null,
						),
					listPrivateContentHashesForUser: () =>
						Effect.succeed(
							privatePlugins.map(({ id, packageId, contentHash }) => ({
								id,
								packageId,
								contentHash,
							})),
						),
					listPrivateForUser: () =>
						Effect.map(Effect.forEach(privatePlugins, retainedPlugin), (plugins) =>
							plugins.filter((plugin): plugin is StoredPlugin => !("unreadable" in plugin)),
						),
					isActiveRevision: ({ pluginId, contentHash }) =>
						Effect.succeed(
							!options.activeRevisionChanged &&
								privatePlugins.some(
									(plugin) => plugin.id === pluginId && plugin.contentHash === contentHash,
								),
						),
					persistRevision: (plugin, identity) =>
						record(recordings, "persisted", { identity, plugin: plugin.manifest }).pipe(
							Effect.as({
								pluginRevisionId: plugin.contentHash,
								pluginId: identity.pluginId ?? `${plugin.manifest.metadata.packageId}-plugin-id`,
							}),
						),
					findPrivateByIdForUser: (pluginId) =>
						Effect.flatMap(findStoredPrivate(pluginId), (plugin) =>
							plugin
								? Effect.flatMap(retainedPlugin(plugin), (retained) =>
										"unreadable" in retained
											? Effect.fail(retained.unreadable)
											: Effect.succeed(plugin),
									)
								: Effect.succeed(null),
						),
					listCompiledPackageArtifacts: (pluginId) =>
						Effect.gen(function* () {
							yield* record(recordings, "artifactReadScopes", yield* transactionScope);
							return {
								source: fixturePluginSource,
								...(options.retainedArtifacts ?? {
									compiledScripts: [],
									catalogs: manifestCatalogs(privateManifest()),
								}),
								recordedManifest:
									options.retainedManifests?.[pluginId] ??
									(yield* findStoredPrivate(pluginId))?.manifest,
							};
						}),
					findUninstalledActivation: (activationId) =>
						Effect.map(Ref.get(recordings), (current) => {
							const plugin = privatePlugins.find(
								(candidate) =>
									candidate.activationId === activationId &&
									current.deactivated.includes(candidate.id),
							);
							return plugin
								? {
										pluginId: plugin.id,
										ownerId: plugin.ownerId,
										installationId:
											installations.find((installation) => installation.pluginId === plugin.id)
												?.id ?? null,
									}
								: null;
						}),
				}),
				Layer.mock(PluginInstallationRepository)({
					assertIngestionActive: () => Effect.void,
					refreshClientConfigsForPlugin: () => Effect.void,
					listForUser: () => Effect.succeed([...installations]),
					provisionSystemInstallationsForAllUsers: () => Effect.void,
					quarantinePackageIdentityConflicts: () => Effect.succeed([]),
					updateHealth: (values) => record(recordings, "healthUpdates", values),
					findById: (id) => Effect.succeed(installations.find((row) => row.id === id) ?? null),
					updateState: (values) =>
						record(recordings, "updated", values).pipe(Effect.as(applyStateUpdate(values))),
					beginIngestionRetirement: (_owner, id) =>
						Effect.flatMap(transactionScope, (scope) =>
							record(recordings, "retirementEvents", `fence:${id}:${scope}`),
						),
					upsertState: (values) =>
						record(recordings, "created", values).pipe(
							Effect.as(
								installationRow({ ...values, isInitialized: false, pluginId: values.pluginId }),
							),
						),
					remove: (id) =>
						Effect.flatMap(transactionScope, (scope) =>
							record(recordings, "retirementEvents", `remove:${id}:${scope}`),
						).pipe(Effect.andThen(record(recordings, "removed", id))),
					quarantineIncompatibleRevision: (pluginId, incompatibilityReason) =>
						record(recordings, "healthUpdates", { pluginId, incompatibilityReason }).pipe(
							Effect.as(
								installations
									.filter((row) => row.pluginId === pluginId)
									.map((row) => ({ id: row.id, userId: row.userId })),
							),
						),
					findByUserAndPlugin: (_user, pluginId) =>
						Effect.gen(function* () {
							if (
								(yield* Ref.get(ingestionLocked)) &&
								options.currentInstallationOnLock?.pluginId === pluginId
							) {
								return options.currentInstallationOnLock;
							}
							return installations.find((row) => row.pluginId === pluginId) ?? null;
						}),
					listPendingLifecycle: (limit, after) => {
						const pending = options.pendingLifecycle ?? [];
						const start = after === undefined ? 0 : pending.indexOf(after) + 1;
						return Effect.succeed(
							pending
								.slice(start, start + limit)
								.map((installationId) => ({
									installationId,
									activationId: "test/private-fixture-activation",
								})),
						);
					},
				}),
				Layer.mock(JobQueue)({
					enqueue: (kind) => record(recordings, "queuedJobs", kind.name).pipe(Effect.as(true)),
				}),
				Layer.mock(FoldMarks)({
					queueRevisionReplay: (input) =>
						record(recordings, "foldChecks", `${input.userId}:${input.pluginId}`),
				}),
				Layer.succeed(PluginInstallationLifecycleDispatcher, {
					dispatch: (input) =>
						record(recordings, "lifecycleDispatches", input).pipe(
							Effect.andThen(
								record(recordings, "dispatched", input.installationId).pipe(
									Effect.andThen(
										options.dispatchFails ||
											options.dispatchFailsFor?.includes(input.installationId)
											? unexpected()
											: Effect.void,
									),
								),
							),
						),
				}),
				Layer.mock(SandboxWorkflowReferenceRepository)({
					hasInstallationReferences: () => Effect.succeed(options.hasWorkflowReferences ?? false),
				}),
				Layer.mock(UploadIntentsService)({
					storeTemporaryDerivative: () => Effect.void,
					readTemporaryUpload: () =>
						Effect.succeed({
							derivative: null,
							fileName: "plugin.zip",
							locator: { type: "local", key: "plugin-upload" },
						}),
					deleteTemporaryUpload: (intentId) =>
						record(recordings, "deletedUploads", intentId).pipe(
							Effect.andThen(
								options.deleteUploadFails
									? Effect.fail(new UploadBadRequest({ reason: { intentId, code: "intent-busy" } }))
									: Effect.void.pipe(Effect.as(undefined)),
							),
						),
					claimTemporaryUpload: (token, ownerId, claimId) =>
						record(recordings, "claimedUploads", { token, claimId, userId: ownerId }).pipe(
							Effect.andThen(
								options.claimUploadFails
									? Effect.fail(new UploadBadRequest({ reason: { code: "token-invalid" } }))
									: Effect.succeed({
											derivative: null,
											fileName: "plugin.zip",
											resolvedPath: "/tmp/plugin.zip",
											intentId: "plugin-upload-intent",
											leaseExpiresAt: "2026-08-27T00:00:00.000Z",
											locator: { key: "plugin-upload", type: "local" as const },
										}),
							),
						),
				}),
				Layer.mock(ObjectStorageService)({
					openObject: () =>
						options.openUploadFails
							? Effect.fail(missingObject())
							: Effect.map(
									Effect.isEffect(options.archiveBytes)
										? options.archiveBytes
										: Effect.succeed(options.archiveBytes ?? new Uint8Array()),
									(archive) => Stream.make(archive),
								),
				}),
			);
			const builderLayer = Layer.succeed(PluginSourceBuilder, {
				build: ({ tree, ...input }) =>
					record(recordings, "builds", { ...input, sourceHash: pluginSourceHash(tree) }).pipe(
						Effect.andThen(() => {
							const { built } = options;
							if (built === undefined) {
								return Effect.die(new Error("The test built no package"));
							}
							return built instanceof PluginBuildFailure || built instanceof PluginBuildUnavailable
								? Effect.fail(built)
								: Effect.succeed({ warnings: [], pluginPackage: built, dependencySources: [] });
						}),
					),
			});
			const ingestionLockLayer = PluginIngestionLock.layer.pipe(
				Layer.provide(Layer.succeed(PluginRevisionActivation, { activated: () => Effect.void })),
			);
			return PluginInstallationService.layer.pipe(
				Layer.provide(ingestionLockLayer),
				Layer.provide(entitlementsLayer(options.entitlements ?? ["pro"])),
				Layer.provide(builderLayer),
				Layer.provideMerge(dependenciesLayer),
				Layer.provideMerge(inspectionLayer),
			);
		}),
	);
};

export const systemEntry = (manifest: PluginManifest): StoredPlugin => ({
	manifest,
	scripts: [],
	ownerId: null,
	scope: "system",
	status: "active",
	packageId: manifest.metadata.packageId,
	id: `${manifest.metadata.packageId}-plugin-id`,
	contentHash: `hash-${manifest.metadata.packageId}`,
	activationId: `${manifest.metadata.packageId}-activation`,
});

export const privatePlugin = storedPrivatePlugin(privateManifest());
export const privateInstallation = installationRow({ pluginId: privatePlugin.id });

export const exampleSystemPlugin = systemEntry(
	privateManifest({ metadata: { ...privateManifest().metadata } }),
);
export const exampleSystemInstallation = installationRow({
	pluginScope: "system",
	pluginId: exampleSystemPlugin.id,
});

export const releasedPlugin = (ryotRelease: string) =>
	storedPrivatePlugin(
		privateManifest({
			ryotRelease,
			metadata: { ...privateManifest().metadata, packageId: testPluginPackageId() },
		}),
	);

export const unreadablePlugin = releasedPlugin("11.1.0");

export const unreadableManifests = {
	[unreadablePlugin.id]: { ...unreadablePlugin.manifest, metadata: { slug: 42 } },
};

export const unreadableInstallation = installationRow({
	isInitialized: true,
	health: "incompatible",
	pluginId: unreadablePlugin.id,
	incompatibilityReason: "rebuild-required",
});
export const unreadableOptions = {
	privatePlugins: [unreadablePlugin],
	retainedManifests: unreadableManifests,
	installations: [unreadableInstallation],
};
