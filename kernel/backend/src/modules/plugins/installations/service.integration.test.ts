import { expect } from "bun:test";

import { DbError } from "@ryot-io/contract/errors";
import { UploadBadRequest } from "@ryot-io/contract/modules/assets/schemas";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import {
	PluginConflictError,
	PluginNotFoundError,
	PluginRequestError,
} from "@ryot-io/contract/modules/plugins/schemas";
import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import { PluginPackageId, UserId } from "@ryot-io/contract/schema/brands";
import { entitlementRequired, type Entitlements } from "@ryot-io/contract/schema/entitlement";
import {
	emptySandboxExecutionMetadata,
	fixtureManifest,
	manifestCatalogs,
	testPluginPackageId,
} from "@ryot-io/contract/testing";
import { validateDefinitionSet } from "@ryot-io/definitions/definition-set";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import {
	PLUGIN_ARCHIVE_LIMITS,
	type PluginArchivePackage,
	readPluginArchive,
	writePluginArchive,
} from "@ryot-io/plugin-archive";
import { pluginSourceHash } from "@ryot-io/plugin-archive/source";
import { PluginBuildFailure, PluginBuildUnavailable } from "@ryot-io/plugin-build/diagnostics";
import { column, field, rows, table } from "@ryot-io/ryotql";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { stringContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { layer } from "@voila.dev/effect-bun-test";
import { Cause, Context, Effect, Exit, Layer, Option, Ref, Result, Stream } from "effect";

import { unexpected } from "#lib/domain/logged-rejection";
import {
	insertManagedAsset,
	managedAssetProperty,
} from "#lib/domain/managed-asset-writes.test-support";
import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { UploadIntentsService } from "#modules/assets/uploads/intents";
import { DefinitionRepository } from "#modules/definitions/repository";
import { NotificationAdmissions } from "#modules/notifications/admission";
import {
	fixturePluginSource,
	recordedAsBuilt,
	withCatalogs,
} from "#modules/plugins/source.test-support";
import { SandboxWorkflowReferenceRepository } from "#modules/scripts/registry/workflow-references";
import { ServerRelease } from "#platform/build-info";
import { DatabaseSession } from "#platform/db/session";
import { entitlementsLayer } from "#platform/entitlements.test-support";
import { JobQueue } from "#platform/jobs/queue";
import { missingObject } from "#platform/storage/errors";
import { databaseLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { PluginPendingActivationRepository } from "../activations/repository";
import { PluginSourceBuilder } from "../builds/builder";
import { pluginSourceBuilderTestLayer } from "../builds/builder.test-support";
import { PluginCatalogInvalidator } from "../catalog/events";
import { PluginSavedViewReferences } from "../catalog/saved-view-references";
import { PluginIngestionLock } from "../packages/ingestion-lock";
import { PluginIngestionRetirement } from "../packages/ingestion-retirement";
import { pluginContentHash } from "../packages/pipeline";
import { PluginRepository, type UnreadablePrivatePlugin } from "../packages/repository";
import { PluginRevisionActivation } from "../packages/revision-activation";
import { SystemPlugins } from "../packages/system";
import type { StoredPlugin } from "../packages/types";
import { decodeRetainedManifest } from "../packages/validation";
import { PluginPublishers } from "../publishers/service";
import { PluginWorkspaceRepository } from "../workspaces/repository";
import { PluginInstallationLifecycleDispatcher } from "./job";
import {
	type PluginInstallationHydratedState,
	PluginInstallationRepository,
	type PluginPrivateInstallationRow,
} from "./repository";
import { PluginInstallationService } from "./service";
import { unavailableActivationRetirements } from "./service.test-support";

const userId = UserId.make("user-1");
const bytes = (value: string) => new TextEncoder().encode(value);
const compiledScriptsFor = (
	manifest: PluginManifest,
	files: Readonly<Record<string, Uint8Array>>,
) =>
	manifest.scripts.map(({ entry }) => ({
		entry,
		javascript: `export const fixture = ${JSON.stringify(files[entry] ? new TextDecoder("utf-8", { fatal: true }).decode(files[entry]) : "")};`,
	}));
type HomeSavedView = Effect.Success<
	ReturnType<PluginInstallationRepository["Service"]["findHomeSavedView"]>
>;

const failureOf = (exit: Exit.Exit<unknown, unknown>) => {
	assert(Exit.isFailure(exit));
	return Option.getOrThrow(Cause.findErrorOption(exit.cause));
};

const privateManifest = (overrides: Partial<PluginManifest> = {}): PluginManifest => ({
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

const builtPackage = (
	manifest: PluginManifest,
	compiledScripts: ReturnType<typeof compiledScriptsFor> = [],
): PluginArchivePackage => recordedAsBuilt(withCatalogs({ manifest, compiledScripts }));

const buildDiagnostics = [
	{
		line: 2,
		code: "TS2304",
		phase: "compile" as const,
		severity: "error" as const,
		file: "manifest/plugin.ts",
		message: "Cannot find name 'definePlugin'.",
	},
];

/** An uploaded source archive and the package the server builds from it. */
const privateUpload = (
	manifest: PluginManifest,
	compiledScripts: ReturnType<typeof compiledScriptsFor> = [],
) => ({
	built: builtPackage(manifest, compiledScripts),
	archiveBytes: writePluginArchive({
		ryotRelease: manifest.ryotRelease,
		source: fixturePluginSource.files,
	}),
});

const storedPrivatePlugin = (manifest: PluginManifest): StoredPlugin => ({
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

const installationRow = (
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
	homeSavedView: null,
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
	readonly deactivated: ReadonlyArray<string>;
	readonly invalidatedAll: ReadonlyArray<void>;
	readonly deletedUploads: ReadonlyArray<string>;
	readonly homeViewEvents: ReadonlyArray<string>;
	readonly retirementEvents: ReadonlyArray<string>;
	readonly savedViewFences: ReadonlyArray<unknown>;
	readonly invalidatedUsers: ReadonlyArray<UserId>;
	readonly integrationFences: ReadonlyArray<unknown>;
	readonly persisted: ReadonlyArray<PersistedPlugin>;
	readonly created: ReadonlyArray<Record<string, unknown>>;
	readonly updated: ReadonlyArray<Record<string, unknown>>;
	readonly clearedPendingActivations: ReadonlyArray<string>;
	readonly readUploads: ReadonlyArray<Record<string, unknown>>;
	readonly healthUpdates: ReadonlyArray<Record<string, unknown>>;
	readonly claimedUploads: ReadonlyArray<Record<string, unknown>>;
	readonly homeViewUpdates: ReadonlyArray<Record<string, unknown>>;
	readonly artifactReadScopes: ReadonlyArray<"root" | "transaction">;
	readonly pendingActivations: ReadonlyArray<Record<string, unknown>>;
	readonly homeViewTransactionScopes: ReadonlyArray<"root" | "transaction">;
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
	deactivated: [],
	readUploads: [],
	healthUpdates: [],
	invalidatedAll: [],
	deletedUploads: [],
	homeViewEvents: [],
	claimedUploads: [],
	savedViewFences: [],
	homeViewUpdates: [],
	retirementEvents: [],
	invalidatedUsers: [],
	integrationFences: [],
	artifactReadScopes: [],
	pendingActivations: [],
	activationRotations: [],
	lifecycleDispatches: [],
	clearedPendingActivations: [],
	homeViewTransactionScopes: [],
};

type FakeInstallationOptions = {
	readonly realBuilder?: boolean;
	readonly dispatchFails?: boolean;
	readonly openUploadFails?: boolean;
	readonly cleanupFailsOnce?: boolean;
	readonly claimUploadFails?: boolean;
	readonly isolatedDatabase?: boolean;
	readonly entitlements?: Entitlements;
	readonly deleteUploadFails?: boolean;
	readonly missingUpdateState?: boolean;
	readonly hasEntityReferences?: boolean;
	readonly activeRevisionChanged?: boolean;
	readonly hasWorkflowReferences?: boolean;
	readonly hasSavedViewReferences?: boolean;
	readonly hasDefinitionReferences?: boolean;
	readonly hasIntegrationReferences?: boolean;
	readonly pendingLifecycle?: ReadonlyArray<string>;
	readonly dispatchFailsFor?: ReadonlyArray<string>;
	readonly dataImpactCounts?: ReadonlyArray<number>;
	readonly currentPrivatePluginOnLock?: StoredPlugin;
	readonly systemPlugins?: ReadonlyArray<StoredPlugin>;
	readonly systemPackageIdAddedOnLock?: PluginPackageId;
	readonly privatePlugins?: ReadonlyArray<StoredPlugin>;
	readonly reservedPackageIds?: ReadonlySet<PluginPackageId>;
	readonly activeCatalogs?: ReturnType<typeof manifestCatalogs>;
	readonly archiveBytes?: Uint8Array | Effect.Effect<Uint8Array>;
	readonly retainedManifests?: Readonly<Record<string, unknown>>;
	readonly currentInstallationOnLock?: PluginInstallationHydratedState;
	readonly homeTargets?: ReadonlyMap<string, NonNullable<HomeSavedView>>;
	readonly installations?: ReadonlyArray<PluginInstallationHydratedState>;
	readonly privateInstallations?: ReadonlyArray<PluginPrivateInstallationRow>;
	readonly built?: PluginBuildFailure | PluginArchivePackage | PluginBuildUnavailable;
	readonly retainedArtifacts?: Pick<
		Effect.Success<ReturnType<PluginRepository["Service"]["listCompiledPackageArtifacts"]>>,
		"catalogs" | "compiledScripts"
	>;
};

class InstallationFakeState extends Context.Service<
	InstallationFakeState,
	{
		readonly recordings: Ref.Ref<Recordings>;
		readonly ingestionLocked: Ref.Ref<boolean>;
		readonly systemPlugins: Ref.Ref<ReadonlyArray<StoredPlugin>>;
	}
>()(
	"@ryot-io/kernel-backend/modules/plugins/installations/service.integration.test/InstallationFakeState",
) {}

class FakeInstallationDependencies extends Context.Service<
	FakeInstallationDependencies,
	{ readonly [Key in keyof Recordings]: Effect.Effect<Recordings[Key]> } & {
		readonly loadSystemPlugin: (plugin: StoredPlugin) => Effect.Effect<void>;
	}
>()(
	"@ryot-io/kernel-backend/modules/plugins/installations/service.integration.test/FakeInstallationDependencies",
) {}

const record = <Key extends keyof Recordings>(
	recordings: Ref.Ref<Recordings>,
	key: Key,
	value: Recordings[Key][number],
) => Ref.update(recordings, (current) => ({ ...current, [key]: [...current[key], value] }));

const makeLayer = (options: FakeInstallationOptions = {}) => {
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
	const stateLayer = Layer.effect(
		InstallationFakeState,
		Effect.gen(function* () {
			return {
				ingestionLocked: yield* Ref.make(false),
				recordings: yield* Ref.make(emptyRecordings),
				systemPlugins: yield* Ref.make<ReadonlyArray<StoredPlugin>>(options.systemPlugins ?? []),
			};
		}),
	);
	const inspectionLayer = Layer.effect(
		FakeInstallationDependencies,
		Effect.gen(function* () {
			const { recordings, systemPlugins } = yield* InstallationFakeState;
			const read = <Key extends keyof Recordings>(key: Key) =>
				Effect.map(Ref.get(recordings), (current) => current[key]);
			return {
				builds: read("builds"),
				removed: read("removed"),
				created: read("created"),
				updated: read("updated"),
				persisted: read("persisted"),
				dispatched: read("dispatched"),
				queuedJobs: read("queuedJobs"),
				deactivated: read("deactivated"),
				readUploads: read("readUploads"),
				healthUpdates: read("healthUpdates"),
				invalidatedAll: read("invalidatedAll"),
				deletedUploads: read("deletedUploads"),
				homeViewEvents: read("homeViewEvents"),
				claimedUploads: read("claimedUploads"),
				savedViewFences: read("savedViewFences"),
				homeViewUpdates: read("homeViewUpdates"),
				retirementEvents: read("retirementEvents"),
				invalidatedUsers: read("invalidatedUsers"),
				integrationFences: read("integrationFences"),
				artifactReadScopes: read("artifactReadScopes"),
				pendingActivations: read("pendingActivations"),
				activationRotations: read("activationRotations"),
				lifecycleDispatches: read("lifecycleDispatches"),
				clearedPendingActivations: read("clearedPendingActivations"),
				homeViewTransactionScopes: read("homeViewTransactionScopes"),
				loadSystemPlugin: (plugin) =>
					Ref.update(systemPlugins, (current) => {
						const index = current.findIndex(({ packageId }) => packageId === plugin.packageId);
						return index === -1
							? [...current, plugin]
							: current.map((existing, position) => (position === index ? plugin : existing));
					}),
			};
		}),
	);
	const dependenciesLayer = Layer.unwrap(
		Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const { recordings, systemPlugins, ingestionLocked } = yield* InstallationFakeState;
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
			return Layer.mergeAll(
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
				Layer.mock(PluginWorkspaceRepository)({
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
					findActiveCatalogs: () => Effect.succeed(options.activeCatalogs ?? {}),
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
					countDataImpact: (_pluginId, impacts) =>
						Effect.succeed({
							shared: false as const,
							counted: impacts.flatMap((impact, index) => {
								const count = options.dataImpactCounts?.[index] ?? 0;
								return count > 0 ? [{ count, impact }] : [];
							}),
						}),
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
					updateHealth: (values) => record(recordings, "healthUpdates", values),
					findById: (id) => Effect.succeed(installations.find((row) => row.id === id) ?? null),
					listPrivateInstallations: () => Effect.succeed([...(options.privateInstallations ?? [])]),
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
					findHomeSavedView: (_ownerId, reference) =>
						Effect.gen(function* () {
							yield* record(recordings, "homeViewTransactionScopes", yield* transactionScope);
							yield* record(recordings, "homeViewEvents", "lock-saved-view");
							return (
								options.homeTargets?.get(
									reference.kind === "custom" ? reference.savedViewId : reference.slug,
								) ?? null
							);
						}),
					setHomeSavedView: (ownerId, id, homeSavedView) =>
						Effect.gen(function* () {
							yield* record(recordings, "homeViewTransactionScopes", yield* transactionScope);
							yield* record(recordings, "homeViewEvents", "set-installation");
							yield* record(recordings, "homeViewUpdates", { id, homeSavedView, userId: ownerId });
							return installations.some((row) => row.id === id && row.userId === ownerId);
						}),
					quarantinePackageIdentityConflicts: (packageId) =>
						Effect.gen(function* () {
							const conflicts = (options.privateInstallations ?? []).filter(
								(row) => row.packageId === packageId && row.incompatibilityReason === null,
							);
							for (const row of conflicts) {
								yield* record(recordings, "healthUpdates", {
									id: row.installationId,
									health: "incompatible",
									incompatibilityReason: "package-identity-conflict",
									healthReason: "The package identity is reserved by an active system plugin",
								});
							}
							return conflicts.map((row) => ({
								userId: row.userId,
								id: row.installationId,
								pluginId: row.pluginId,
							}));
						}),
				}),
				Layer.mock(JobQueue)({
					enqueue: (kind) => record(recordings, "queuedJobs", kind.name).pipe(Effect.as(true)),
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
				Layer.succeed(PluginSavedViewReferences, {
					hasCustomSavedViewReferences: (ownerId, installationId) =>
						record(recordings, "savedViewFences", { installationId, userId: ownerId }).pipe(
							Effect.as(options.hasSavedViewReferences ?? false),
						),
				}),
				Layer.mock(UploadIntentsService)({
					readTemporaryUpload: (token, ownerId) =>
						record(recordings, "readUploads", { token, userId: ownerId }).pipe(
							Effect.as({
								fileName: "plugin.zip",
								locator: { key: "plugin-upload", type: "local" as const },
							}),
						),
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
		}),
	);
	const builderLayer = options.realBuilder
		? pluginSourceBuilderTestLayer
		: Layer.effect(
				PluginSourceBuilder,
				Effect.gen(function* () {
					const { recordings } = yield* InstallationFakeState;
					return PluginSourceBuilder.of({
						build: ({ tree, ...input }) =>
							record(recordings, "builds", { ...input, sourceHash: pluginSourceHash(tree) }).pipe(
								Effect.andThen(() => {
									const { built } = options;
									if (built === undefined) {
										return Effect.die(new Error("The test built no package"));
									}
									return built instanceof PluginBuildFailure ||
										built instanceof PluginBuildUnavailable
										? Effect.fail(built)
										: Effect.succeed({ warnings: [], pluginPackage: built });
								}),
							),
					});
				}),
			);
	const ingestionLockLayer = PluginIngestionLock.layer.pipe(
		Layer.provide(Layer.succeed(PluginRevisionActivation, { activated: () => Effect.void })),
	);
	return PluginInstallationService.layer.pipe(
		Layer.provide(ingestionLockLayer),
		Layer.provide(unavailableActivationRetirements),
		Layer.provide(entitlementsLayer(options.entitlements ?? ["pro"])),
		Layer.provide(builderLayer),
		Layer.provideMerge(dependenciesLayer),
		Layer.provideMerge(inspectionLayer),
		Layer.provideMerge(stateLayer),
		Layer.provideMerge(
			options.isolatedDatabase
				? isolatedDatabaseLayer("plugin_installation_service")
				: databaseLayer,
		),
	);
};

const bootstrapScript = {
	...emptySandboxExecutionMetadata,
	name: "Fixture Bootstrap",
	kind: "operation" as const,
	slug: "script.fixture-bootstrap",
	entry: "backend/bootstrap/bootstrap.sandbox.ts",
};

const bootstrapScriptSource = `import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";

export default defineOperation({
	name: "Fixture Bootstrap",
	slug: "script.fixture-bootstrap",
	output: Schema.Null,
	input: Schema.Unknown,
	run: () => Effect.succeed({ output: null }),
});
`;

const requireFixtureScript = () => {
	const script = fixtureManifest().scripts[0];
	assert(script);
	return script;
};

const userBootstrapEntry = {
	slug: "seed",
	description: "Seed owner data",
	scriptSlug: bootstrapScript.slug,
};

const systemEntry = (manifest: PluginManifest): StoredPlugin => ({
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

layer(makeLayer({ deleteUploadFails: true, ...privateUpload(privateManifest()) }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"claims, reads, and best-effort deletes an uploaded plugin archive",
			() => {
				const token = "plugin-upload-token";
				return Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					const installed = yield* service.installPrivatePlugin({
						userId,
						config: {},
						approver: false,
						uploadToken: token,
					});
					expect(installed).toEqual<unknown>({
						status: "active",
						pluginId: "test/private-fixture-plugin-id",
						activationId: "test/private-fixture-activation",
						id: "test/private-fixture-plugin-id-installation",
					});
					expect(yield* fake.claimedUploads).toEqual([
						{ token, userId, claimId: `plugin-package:${sha256Hex(token)}` },
					]);
					expect(yield* fake.deletedUploads).toEqual(["plugin-upload-intent"]);
				});
			},
			testTimeout,
		);
	},
);

const cachedManifest = privateManifest({
	metadata: { ...privateManifest().metadata, version: "9.9.9" },
});

layer(
	makeLayer({
		built: builtPackage(privateManifest()),
		archiveBytes: writePluginArchive({
			source: fixturePluginSource.files,
			ryotRelease: cachedManifest.ryotRelease,
			cache: withCatalogs({ compiledScripts: [], manifest: cachedManifest }),
		}),
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"builds an uploaded archive's source as its owner and ignores the archive's cache",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				yield* service.installPrivatePlugin({
					userId,
					config: {},
					approver: false,
					uploadToken: "upload",
				});
				expect(yield* fake.builds).toEqual([
					{
						owner: userId,
						lane: "interactive",
						ryotRelease: yield* ServerRelease,
						sourceHash: fixturePluginSource.hash,
					},
				]);
				expect((yield* fake.persisted).map(({ plugin }) => plugin.metadata.version)).toEqual([
					privateManifest().metadata.version,
				]);
			}),
		testTimeout,
	);
});

const fixtureArchivePath = Bun.fileURLToPath(
	new URL("../../../../../../plugins/fixture/dist/example/fixture.zip", import.meta.url),
);

layer(
	makeLayer({
		realBuilder: true,
		archiveBytes: Effect.promise(() => Bun.file(fixtureArchivePath).bytes()),
	}),
	{ excludeTestServices: true },
)("plugin installation harness", (test) => {
	test.effect(
		"installs a plugin the sandbox and compiler workers build from its uploaded source",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const cli = yield* readPluginArchive(
					yield* Effect.promise(() => Bun.file(fixtureArchivePath).bytes()),
					WORKSPACE_VERSION,
				);
				assert(cli.cache);
				yield* service
					.installPrivatePlugin({ userId, config: {}, approver: false, uploadToken: "upload" })
					.pipe(Effect.provideService(ServerRelease, cli.ryotRelease));
				expect((yield* fake.persisted).map(({ plugin }) => plugin)).toEqual([cli.cache.manifest]);
			}),
		testTimeout,
	);
});

for (const { built, reason } of [
	{
		built: new PluginBuildFailure({ diagnostics: buildDiagnostics }),
		reason: { code: "build-failed" as const, diagnostics: buildDiagnostics },
	},
	{
		reason: { code: "build-unavailable" as const },
		built: new PluginBuildUnavailable({ message: "No compiler worker is available" }),
	},
]) {
	layer(makeLayer({ ...privateUpload(privateManifest()), built }))(
		"plugin installation harness",
		(test) => {
			test.effect(
				`answers an upload whose build fails with ${reason.code} and deletes the claimed upload`,
				() =>
					Effect.gen(function* () {
						const fake = yield* FakeInstallationDependencies;
						const service = yield* PluginInstallationService;
						for (const failure of [
							yield* Effect.flip(service.inspectPrivatePlugin({ userId, uploadToken: "upload" })),
							yield* Effect.flip(
								service.installPrivatePlugin({
									userId,
									config: {},
									approver: false,
									uploadToken: "upload",
								}),
							),
							yield* Effect.flip(service.pushPrivatePlugin({ userId, uploadToken: "upload" })),
						]) {
							expect(failure).toEqual(new PluginRequestError({ reason }));
						}
						expect(yield* fake.persisted).toEqual([]);
						expect(yield* fake.deletedUploads).toEqual([
							"plugin-upload-intent",
							"plugin-upload-intent",
						]);
					}),
				testTimeout,
			);
		},
	);
}

const inspectedManifest = privateManifest({ httpOrigins: ["https://example.com"] });

layer(makeLayer(privateUpload(inspectedManifest)))("plugin installation harness", (test) => {
	test.effect(
		"inspects an uploaded archive without claiming, deleting, or installing it",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const manifest = inspectedManifest;
				const inspection = yield* service.inspectPrivatePlugin({
					userId,
					uploadToken: "plugin-upload-token",
				});
				expect(inspection).toEqual<unknown>({
					configSchema: manifest.configSchema,
					review: {
						impact: [],
						baseCatalogs: {},
						metadata: manifest.metadata,
						catalogs: manifestCatalogs(manifest),
						changes: [{ kind: "site", origin: "https://example.com" }],
					},
				});
				expect(yield* fake.readUploads).toEqual([{ userId, token: "plugin-upload-token" }]);
				expect(yield* fake.claimedUploads).toEqual([]);
				expect(yield* fake.deletedUploads).toEqual([]);
				expect(yield* fake.persisted).toEqual([]);
				expect(yield* fake.created).toEqual([]);
			}),
		testTimeout,
	);
});

const inspectedPlugin = storedPrivatePlugin(inspectedManifest);
const inspectedInstallation = installationRow({ pluginId: inspectedPlugin.id });
const widenedManifest = privateManifest({
	httpOrigins: ["https://example.com", "https://api.example.org"],
});

for (const { name, changes, retainedManifests } of [
	{
		retainedManifests: {},
		changes: [{ kind: "site", origin: "https://api.example.org" }],
		name: "reviews only what an update candidate adds to the active revision",
	},
	{
		name: "reviews everything an update candidate may do when the active revision is unreadable",
		retainedManifests: { [inspectedPlugin.id]: { ...inspectedManifest, metadata: { slug: 42 } } },
		changes: [
			{ kind: "site", origin: "https://api.example.org" },
			{ kind: "site", origin: "https://example.com" },
		],
	},
]) {
	layer(
		makeLayer({
			retainedManifests,
			privatePlugins: [inspectedPlugin],
			installations: [inspectedInstallation],
			...privateUpload(widenedManifest),
		}),
	)("plugin installation harness", (test) => {
		test.effect(
			name,
			() =>
				Effect.gen(function* () {
					const service = yield* PluginInstallationService;
					const inspection = yield* service.inspectPrivatePlugin({
						userId,
						uploadToken: "plugin-upload-token",
						installationId: inspectedInstallation.id,
					});
					expect(inspection.review.changes).toEqual<unknown>(changes);
					expect(inspection.review.impact).toEqual([]);
				}),
			testTimeout,
		);
	});
}

const entitySchema = (
	slug: string,
	fields: PluginManifest["entitySchemas"][number]["propertiesSchema"]["fields"],
) => ({
	slug,
	icon: "box",
	eventSchemas: [],
	propertiesSchema: { fields },
	name: { key: `test.${slug}` },
});
const kindProperty = (values: ReadonlyArray<string>) =>
	({
		type: "enum",
		description: "Kind",
		label: { key: "test.kind" },
		choices: { kind: "static", values: values.map((value) => ({ value })) },
	}) as const;
const breakingBase = privateManifest({
	httpOrigins: ["https://example.com"],
	entitySchemas: [
		entitySchema("notes", {
			kind: kindProperty(["one", "two"]),
			rating: { type: "number", description: "Rating", label: { key: "test.rating" } },
		}),
		entitySchema("old", {}),
	],
});
const breakingCandidate = privateManifest({
	httpOrigins: ["https://example.com"],
	entitySchemas: [entitySchema("notes", { kind: kindProperty(["one"]) })],
});
const breakingPlugin = storedPrivatePlugin(breakingBase);
const breakingInstallation = installationRow({ pluginId: breakingPlugin.id });
const breakingOptions = (dataImpactCounts: ReadonlyArray<number>) => ({
	dataImpactCounts,
	privatePlugins: [breakingPlugin],
	installations: [breakingInstallation],
	activeCatalogs: manifestCatalogs(breakingBase),
	...privateUpload(breakingCandidate),
});

layer(makeLayer(breakingOptions([0, 4, 2])))("plugin installation harness", (test) => {
	test.effect(
		"reviews what an update candidate's breaking schema changes do to stored rows",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const { review } = yield* service.inspectPrivatePlugin({
					userId,
					uploadToken: "plugin-upload-token",
					installationId: breakingInstallation.id,
				});
				expect(review.impact).toEqual<unknown>([
					{
						count: 4,
						type: "entity",
						kind: "property-removed",
						name: { key: "test.notes" },
						property: { key: "test.rating" },
					},
					{ count: 2, type: "entity", kind: "type-removed", name: { key: "test.old" } },
				]);
				expect(review.baseCatalogs).toEqual({
					en: {
						"test.old": [{ type: 0, value: "test.old" }],
						"test.rating": [{ type: 0, value: "test.rating" }],
					},
				});
			}),
		testTimeout,
	);
});

layer(makeLayer(breakingOptions([50_001])))("plugin installation harness", (test) => {
	test.effect(
		"refuses to review a candidate that rewrites or deletes too many stored rows",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				expect(
					yield* Effect.flip(
						service.inspectPrivatePlugin({
							userId,
							uploadToken: "plugin-upload-token",
							installationId: breakingInstallation.id,
						}),
					),
				).toEqual(new PluginRequestError({ reason: { code: "data-impact-too-large" } }));
			}),
		testTimeout,
	);
});

const otherPackagePlugin = storedPrivatePlugin(
	privateManifest({
		metadata: {
			...privateManifest().metadata,
			packageId: PluginPackageId.make("test/other-fixture"),
		},
	}),
);
const otherPackageInstallation = installationRow({ pluginId: otherPackagePlugin.id });

layer(
	makeLayer({
		privatePlugins: [otherPackagePlugin],
		installations: [otherPackageInstallation],
		...privateUpload(privateManifest()),
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"inspects an update candidate against the selected installation's package",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const failure = failureOf(
					yield* Effect.exit(
						service.inspectPrivatePlugin({
							userId,
							uploadToken: "plugin-upload-token",
							installationId: otherPackageInstallation.id,
						}),
					),
				);
				assert(failure instanceof PluginRequestError);
				expect(failure.reason).toEqual<unknown>({
					code: "package-id-mismatch",
					pluginId: otherPackagePlugin.id,
					expectedPackageId: otherPackagePlugin.packageId,
					packageId: privateManifest().metadata.packageId,
				});
			}),
		testTimeout,
	);
});

layer(makeLayer({ entitlements: [] }))("plugin installation without Pro", (test) => {
	test.effect(
		"requires Pro before reading a private plugin upload",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				for (const failure of [
					yield* Effect.flip(
						service.installPrivatePlugin({
							userId,
							config: {},
							approver: false,
							uploadToken: "upload",
						}),
					),
					yield* Effect.flip(
						service.updatePrivatePlugin({
							userId,
							config: {},
							approver: false,
							contentHash: "hash",
							uploadToken: "upload",
							installationId: "installation",
						}),
					),
				]) {
					expect(failure).toEqual(entitlementRequired("pro"));
				}
				expect(yield* fake.deletedUploads).toEqual([]);
			}),
		testTimeout,
	);
});

layer(makeLayer({ claimUploadFails: true }))("plugin installation harness", (test) => {
	test.effect(
		"maps an unavailable upload claim without attempting cleanup",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const exit = yield* Effect.exit(
					service.installPrivatePlugin({
						userId,
						config: {},
						approver: false,
						uploadToken: "missing",
					}),
				);
				const failure = failureOf(exit);
				assert(failure instanceof PluginRequestError);
				expect(failure.reason).toEqual({ code: "upload-unavailable" });
				expect(yield* fake.deletedUploads).toEqual([]);
			}),
		testTimeout,
	);
});

layer(makeLayer({ archiveBytes: new Uint8Array([1, 2, 3]) }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"maps an invalid archive and deletes the claimed upload",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					const exit = yield* Effect.exit(
						service.installPrivatePlugin({
							userId,
							config: {},
							approver: false,
							uploadToken: "corrupt",
						}),
					);
					const failure = failureOf(exit);
					assert(failure instanceof PluginRequestError);
					expect(failure.reason).toEqual({
						issue: "malformed-zip",
						code: "package-archive-invalid",
					});
					expect(yield* fake.deletedUploads).toEqual(["plugin-upload-intent"]);
				}),
			testTimeout,
		);
	},
);

layer(makeLayer({ archiveBytes: new Uint8Array(PLUGIN_ARCHIVE_LIMITS.maxCompressedBytes + 1) }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"rejects a private upload beyond archive container limits before persistence",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					const exit = yield* Effect.exit(
						service.installPrivatePlugin({
							userId,
							config: {},
							approver: false,
							uploadToken: "oversized",
						}),
					);
					const failure = failureOf(exit);
					assert(failure instanceof PluginRequestError);
					expect(failure.reason).toEqual({
						code: "package-archive-invalid",
						issue: "compressed-bytes-exceeded",
					});
					expect(yield* fake.persisted).toEqual([]);
					expect(yield* fake.deletedUploads).toEqual(["plugin-upload-intent"]);
				}),
			testTimeout,
		);
	},
);

layer(makeLayer({ openUploadFails: true }))("plugin installation harness", (test) => {
	test.effect(
		"maps an unavailable archive object and deletes the claimed upload",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const exit = yield* Effect.exit(
					service.installPrivatePlugin({
						userId,
						config: {},
						approver: false,
						uploadToken: "missing-object",
					}),
				);
				const failure = failureOf(exit);
				assert(failure instanceof PluginRequestError);
				expect(failure.reason).toEqual({ code: "upload-unavailable" });
				expect(yield* fake.deletedUploads).toEqual(["plugin-upload-intent"]);
			}),
		testTimeout,
	);
});

layer(makeLayer())("plugin installation harness", (test) => {
	test.effect(
		"checks update ownership before claiming the upload",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const exit = yield* Effect.exit(
					service.updatePrivatePlugin({
						userId,
						config: {},
						approver: false,
						uploadToken: "unused",
						contentHash: "unknown",
						installationId: "not-installed",
					}),
				);
				const failure = failureOf(exit);
				assert(failure instanceof PluginNotFoundError);
				expect(yield* fake.claimedUploads).toEqual([]);
			}),
		testTimeout,
	);
});

const manyScriptsManifest = privateManifest({
	scripts: Array.from({ length: 33 }, (_unused, index) => ({
		kind: "operation",
		...emptySandboxExecutionMetadata,
		slug: `task-${index}`,
		name: `Task ${index}`,
		entry: `backend/task-${index}.sandbox.ts`,
	})),
});

layer(
	makeLayer({ ...privateUpload(manyScriptsManifest, compiledScriptsFor(manyScriptsManifest, {})) }),
)("plugin installation harness", (test) => {
	test.effect(
		"installs a build with more than 32 compiled scripts",
		() => {
			return Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				yield* service.installPrivatePlugin({
					userId,
					config: {},
					approver: false,
					uploadToken: "many-scripts",
				});
				expect(yield* fake.persisted).toHaveLength(1);
			});
		},
		testTimeout,
	);
});

layer(makeLayer())("plugin installation harness", (test) => {
	test.effect(
		"rejects only the private manifest surfaces that cannot carry user subject",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const fixture = fixtureManifest();
				const script = requireFixtureScript();
				const manifest = privateManifest({
					hooks: fixture.hooks,
					userBootstrap: [userBootstrapEntry],
					entitySchemas: fixture.entitySchemas,
					signalSchemas: fixture.signalSchemas,
					httpOrigins: ["https://example.com"],
					scripts: [...fixture.scripts, bootstrapScript],
					relationshipSchemas: fixture.relationshipSchemas,
					httpRateLimits: [
						{ requests: 1, key: "outbound", intervalMs: 1_000, origins: ["https://example.com"] },
					],
					crons: [
						{
							slug: "hourly",
							description: "Hourly",
							scriptSlug: script.slug,
							schedule: { cron: "0 * * * *" },
						},
					],
				});
				const files = Object.fromEntries(
					manifest.scripts.map(({ entry }) => [entry, bytes("source")]),
				);
				const exit = yield* Effect.exit(
					service.installPrivatePlugin(
						recordedAsBuilt(
							withCatalogs({
								userId,
								manifest,
								config: {},
								approver: false,
								source: fixturePluginSource,
								compiledScripts: compiledScriptsFor(manifest, files),
							}),
						),
					),
				);
				const failure = failureOf(exit);
				assert(failure instanceof PluginRequestError);
				assert(failure.reason.code === "unsupported-manifest-surface");
				expect([...failure.reason.surfaces].sort(compareCodeUnits)).toEqual(["httpRateLimits"]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		systemPlugins: [systemEntry(privateManifest({ metadata: { ...privateManifest().metadata } }))],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"reserves package UUIDs owned by active system plugins",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const exit = yield* Effect.exit(
					service.installPrivatePlugin(
						recordedAsBuilt(
							withCatalogs({
								userId,
								config: {},
								approver: false,
								compiledScripts: [],
								source: fixturePluginSource,
								manifest: privateManifest({ metadata: { ...privateManifest().metadata } }),
							}),
						),
					),
				);
				const failure = failureOf(exit);
				assert(failure instanceof PluginRequestError);
				expect(failure.reason).toEqual({
					code: "reserved-system-identity",
					packageId: privateManifest().metadata.packageId,
				});
			}),
		testTimeout,
	);
});

layer(makeLayer({ systemPackageIdAddedOnLock: privateManifest().metadata.packageId }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"rechecks system package UUID claims after install preparation",
			() => {
				const manifest = privateManifest();
				return Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					const failure = failureOf(
						yield* Effect.exit(
							service.installPrivatePlugin(
								recordedAsBuilt(
									withCatalogs({
										userId,
										manifest,
										config: {},
										approver: false,
										compiledScripts: [],
										source: fixturePluginSource,
									}),
								),
							),
						),
					);
					assert(failure instanceof PluginRequestError);
					expect(failure.reason).toEqual({
						code: "reserved-system-identity",
						packageId: manifest.metadata.packageId,
					});
					expect(yield* fake.persisted).toEqual([]);
				});
			},
			testTimeout,
		);
	},
);

const configuredManifest = privateManifest({
	configSchema: {
		unknownKeys: "strict",
		fields: {
			region: {
				type: "string",
				defaultValue: "eu",
				description: "Region",
				label: { key: "test.region" },
			},
			token: {
				secret: true,
				type: "string",
				description: "Token",
				label: { key: "test.token" },
				validation: { required: true },
			},
		},
	},
});

layer(makeLayer())("plugin installation harness", (test) => {
	test.effect(
		"applies config defaults and persists validated config",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const installed = yield* service.installPrivatePlugin(
					recordedAsBuilt(
						withCatalogs({
							userId,
							approver: false,
							compiledScripts: [],
							source: fixturePluginSource,
							manifest: configuredManifest,
							config: { token: "secret-value" },
						}),
					),
				);
				expect((yield* fake.created)[0]).toMatchObject({
					isHidden: false,
					health: "installing",
					config: { region: "eu", token: "secret-value" },
				});
				expect(installed).toEqual<unknown>({
					status: "active",
					pluginId: "test/private-fixture-plugin-id",
					activationId: "test/private-fixture-activation",
					id: "test/private-fixture-plugin-id-installation",
				});
				expect(yield* fake.invalidatedUsers).toEqual([userId]);
			}),
		testTimeout,
	);
});

layer(makeLayer())("plugin installation harness", (test) => {
	test.effect(
		"rejects config missing a required value before persisting",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const exit = yield* Effect.exit(
					service.installPrivatePlugin(
						recordedAsBuilt(
							withCatalogs({
								userId,
								config: {},
								approver: false,
								compiledScripts: [],
								source: fixturePluginSource,
								manifest: configuredManifest,
							}),
						),
					),
				);
				const failure = failureOf(exit);
				assert(failure instanceof PluginRequestError);
				expect(failure.reason.code).toBe("validation-failed");
				expect(yield* fake.created).toEqual([]);
			}),
		testTimeout,
	);
});

const privatePlugin = storedPrivatePlugin(privateManifest());
const privateInstallation = installationRow({ pluginId: privatePlugin.id });

const pushedContentHash = (manifest: PluginManifest) =>
	pluginContentHash(fixturePluginSource.hash, manifest, manifestCatalogs(manifest), []);

layer(makeLayer(privateUpload(privateManifest())))("plugin push harness", (test) => {
	test.effect(
		"installs a pushed package the caller has not installed with an empty config",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				expect(
					yield* service.pushPrivatePlugin({ userId, uploadToken: "upload" }),
				).toEqual<unknown>({
					status: "active",
					pluginId: "test/private-fixture-plugin-id",
					id: "test/private-fixture-plugin-id-installation",
					contentHash: pushedContentHash(privateManifest()),
				});
				expect((yield* fake.created).map(({ config }) => config)).toEqual([{}]);
				expect(yield* fake.lifecycleDispatches).toEqual([
					{
						activationId: "test/private-fixture-activation",
						installationId: "test/private-fixture-plugin-id-installation",
					},
				]);
				expect(yield* fake.deletedUploads).toEqual(["plugin-upload-intent"]);
			}),
		testTimeout,
	);
});

const requiredConfigManifest = privateManifest({
	configSchema: {
		unknownKeys: "strict",
		fields: {
			endpoint: {
				type: "string",
				validation: { required: true },
				label: { key: "test.endpoint" },
				description: "Required endpoint",
			},
		},
	},
});

layer(makeLayer(privateUpload(requiredConfigManifest)))("plugin push harness", (test) => {
	test.effect(
		"refuses a new pushed package whose configuration requires values, like an install",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const failure = yield* Effect.flip(
					service.pushPrivatePlugin({ userId, uploadToken: "upload" }),
				);
				assert(failure instanceof PluginRequestError);
				expect(failure.reason.code).toBe("validation-failed");
				expect(yield* fake.persisted).toEqual([]);
				expect(yield* fake.created).toEqual([]);
			}),
		testTimeout,
	);
});

const pushedUpdateManifest = privateManifest({
	metadata: { ...privateManifest().metadata, version: "2.0.0" },
});

layer(
	makeLayer({
		privatePlugins: [privatePlugin],
		installations: [privateInstallation],
		...privateUpload(pushedUpdateManifest),
	}),
)("plugin push harness", (test) => {
	test.effect(
		"updates the caller's private plugin with the pushed package's ID and keeps its config",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				expect(
					yield* service.pushPrivatePlugin({ userId, uploadToken: "upload" }),
				).toEqual<unknown>({
					status: "active",
					pluginId: privatePlugin.id,
					id: privateInstallation.id,
					contentHash: pushedContentHash(pushedUpdateManifest),
				});
				expect(yield* fake.persisted).toEqual([
					{
						plugin: pushedUpdateManifest,
						identity: { scope: "user", ownerId: userId, pluginId: privatePlugin.id },
					},
				]);
				expect(yield* fake.created).toEqual([]);
				expect((yield* fake.updated).map(({ config }) => config)).toEqual([
					privateInstallation.config,
				]);
				expect(yield* fake.deletedUploads).toEqual(["plugin-upload-intent"]);
			}),
		testTimeout,
	);
});

layer(makeLayer({ privatePlugins: [privatePlugin] }))("plugin installation harness", (test) => {
	test.effect(
		"refuses a second private plugin with the same slug",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const exit = yield* Effect.exit(
					service.installPrivatePlugin(
						recordedAsBuilt(
							withCatalogs({
								userId,
								config: {},
								approver: false,
								compiledScripts: [],
								source: fixturePluginSource,
								manifest: privateManifest(),
							}),
						),
					),
				);
				const failure = failureOf(exit);
				assert(failure instanceof PluginConflictError);
				expect(failure.reason).toEqual({
					code: "already-installed",
					packageId: privatePlugin.packageId,
				});
			}),
		testTimeout,
	);
});

const globalHomeViewSlug = "global-view";

layer(
	makeLayer({
		privatePlugins: [privatePlugin],
		installations: [privateInstallation],
		homeTargets: new Map<string, NonNullable<HomeSavedView>>([
			[
				globalHomeViewSlug,
				{ view: { isHidden: false, renderer: { kind: "kernel", name: "entity-browser" } } },
			],
		]),
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"sets and clears a usable home view without requiring workspace placement",
		() => {
			const savedViewSlug = globalHomeViewSlug;
			return Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				expect(
					yield* service.setHomeView(userId, privateInstallation.id, {
						savedView: { kind: "kernel", slug: savedViewSlug },
					}),
				).toEqual({ savedView: { kind: "kernel", slug: savedViewSlug } });
				expect(
					yield* service.setHomeView(userId, privateInstallation.id, { savedView: null }),
				).toEqual({ savedView: null });
				expect(yield* fake.homeViewUpdates).toEqual([
					{
						userId,
						id: privateInstallation.id,
						homeSavedView: { kind: "kernel", slug: savedViewSlug },
					},
					{ userId, homeSavedView: null, id: privateInstallation.id },
				]);
				expect(yield* fake.invalidatedUsers).toEqual([userId, userId]);
				expect(yield* fake.homeViewEvents).toEqual([
					"lock-saved-view",
					"set-installation",
					"set-installation",
				]);
				expect(yield* fake.homeViewTransactionScopes).toEqual([
					"transaction",
					"transaction",
					"transaction",
				]);
			});
		},
		testTimeout,
	);
});

const pageHomeViewSlug = "plugin-view";
const pagePlugin = storedPrivatePlugin(
	privateManifest({
		client: {
			homeView: null,
			exports: {
				summary: {
					kind: "page",
					entry: "client/summary.tsx",
					settingsSchema: { fields: {} },
					automaticEntityPresentations: false,
				},
			},
		},
	}),
);

layer(
	makeLayer({
		privatePlugins: [pagePlugin],
		installations: [installationRow({ pluginId: pagePlugin.id })],
		homeTargets: new Map([
			[
				pageHomeViewSlug,
				{
					view: {
						isHidden: false,
						renderer: { kind: "plugin", exportName: "summary", pluginId: pagePlugin.id },
					},
				},
			],
		]),
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"accepts a home view backed by an advertised plugin page",
		() => {
			const savedViewSlug = pageHomeViewSlug;
			return Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				expect(
					yield* service.setHomeView(userId, `${pagePlugin.id}-installation`, {
						savedView: { kind: "kernel", slug: savedViewSlug },
					}),
				).toEqual({ savedView: { kind: "kernel", slug: savedViewSlug } });
			});
		},
		testTimeout,
	);
});

const hiddenHomeViewSlug = "hidden-view";
const unavailableHomeViewSlug = "unavailable-view";
const missingHomeViewSlug = "missing-view";

layer(
	makeLayer({
		privatePlugins: [privatePlugin],
		installations: [privateInstallation],
		homeTargets: new Map<string, NonNullable<HomeSavedView>>([
			[
				hiddenHomeViewSlug,
				{ view: { isHidden: true, renderer: { kind: "kernel", name: "entity-browser" } } },
			],
			[
				unavailableHomeViewSlug,
				{
					view: {
						isHidden: false,
						renderer: { kind: "plugin", exportName: "missing", pluginId: privatePlugin.id },
					},
				},
			],
		]),
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"rejects missing, hidden, and unusable home views",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				for (const [savedViewSlug, code] of [
					[missingHomeViewSlug, "home-view-not-found"],
					[hiddenHomeViewSlug, "home-view-hidden"],
					[unavailableHomeViewSlug, "home-view-renderer-unavailable"],
				] as const) {
					expect(
						failureOf(
							yield* Effect.exit(
								service.setHomeView(userId, privateInstallation.id, {
									savedView: { kind: "kernel", slug: savedViewSlug },
								}),
							),
						),
					).toMatchObject({
						_tag: "PluginRequestError",
						reason: { code, reference: { kind: "kernel", slug: savedViewSlug } },
					});
				}
				expect(yield* fake.homeViewUpdates).toEqual([]);
			}),
		testTimeout,
	);
});

const configuredPlugin = storedPrivatePlugin(configuredManifest);
const configuredInstallation = installationRow({
	pluginId: configuredPlugin.id,
	config: { region: "us", token: "stored-secret" },
});

layer(makeLayer({ privatePlugins: [configuredPlugin], installations: [configuredInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"replaces config while preserving omitted secrets and returning a safe response",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					const result = yield* service.updateInstallation(userId, configuredInstallation.id, {
						sortOrder: 7,
						config: { region: "ca" },
					});

					expect((yield* fake.updated)[0]).toMatchObject({
						sortOrder: 7,
						config: { region: "ca", token: "stored-secret" },
					});
					expect(result).toEqual<unknown>({
						pluginId: configuredPlugin.id,
						id: "test/private-fixture-plugin-id-installation",
					});
				}),
			testTimeout,
		);
	},
);

layer(
	makeLayer({
		missingUpdateState: true,
		privatePlugins: [privatePlugin],
		installations: [privateInstallation],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"rejects an update when the installation write affects no row",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				for (const update of [
					Effect.asVoid(
						service.updateInstallation(userId, privateInstallation.id, { sortOrder: 1 }),
					),
					Effect.asVoid(
						service.updatePrivatePlugin(
							recordedAsBuilt(
								withCatalogs({
									userId,
									approver: false,
									compiledScripts: [],
									source: fixturePluginSource,
									manifest: privateManifest(),
									contentHash: privatePlugin.contentHash,
									installationId: privateInstallation.id,
								}),
							),
						),
					),
				]) {
					const failure = failureOf(yield* Effect.exit(update));
					assert(failure instanceof PluginNotFoundError);
					expect(failure.reason).toEqual<unknown>({
						code: "plugin-not-found",
						pluginId: privatePlugin.id,
					});
				}
				expect(yield* fake.invalidatedUsers).toEqual([]);
			}),
		testTimeout,
	);
});

layer(makeLayer({ privatePlugins: [configuredPlugin], installations: [configuredInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"applies defaults to omitted config fields and rejects invalid replacements",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					const reset = yield* service.updateInstallation(userId, configuredInstallation.id, {
						config: {},
					});
					expect((yield* fake.updated)[0]).toMatchObject({
						config: { region: "eu", token: "stored-secret" },
					});
					expect(reset).toEqual<unknown>({
						id: configuredInstallation.id,
						pluginId: configuredPlugin.id,
					});

					const failure = failureOf(
						yield* Effect.exit(
							service.updateInstallation(userId, configuredInstallation.id, {
								config: { region: 42 },
							}),
						),
					);
					expect(failure).toMatchObject({
						_tag: "PluginRequestError",
						reason: { code: "validation-failed" },
					});
					expect(yield* fake.updated).toHaveLength(1);
				}),
			testTimeout,
		);
	},
);

const assetConfiguredPlugin = storedPrivatePlugin(
	privateManifest({
		configSchema: { unknownKeys: "strict", fields: { image: managedAssetProperty } },
	}),
);
const assetConfiguredInstallation = installationRow({ pluginId: assetConfiguredPlugin.id });

layer(
	makeLayer({
		isolatedDatabase: true,
		privatePlugins: [assetConfiguredPlugin],
		installations: [assetConfiguredInstallation],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"rejects installation settings that reference another user's managed asset",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const foreign = yield* insertManagedAsset(UserId.make("installation-asset-foreign"));
				assertExitFails(
					yield* Effect.exit(
						service.updateInstallation(userId, assetConfiguredInstallation.id, {
							config: { image: foreign },
						}),
					),
					new PluginRequestError({ reason: { code: "asset-forbidden" } }),
				);
				expect(yield* fake.updated).toEqual([]);
			}),
		testTimeout,
	);
});

const exampleSystemPlugin = systemEntry(
	privateManifest({ metadata: { ...privateManifest().metadata } }),
);
const exampleSystemInstallation = installationRow({
	pluginScope: "system",
	pluginId: exampleSystemPlugin.id,
});

layer(makeLayer({ installations: [exampleSystemInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"allows system controls but rejects system config changes",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					yield* fake.loadSystemPlugin(exampleSystemPlugin);

					expect(
						yield* service.updateInstallation(userId, exampleSystemInstallation.id, {
							sortOrder: 4,
							isHidden: true,
						}),
					).toEqual<unknown>({
						id: exampleSystemInstallation.id,
						pluginId: exampleSystemPlugin.id,
					});
					expect(
						failureOf(
							yield* Effect.exit(
								service.updateInstallation(userId, exampleSystemInstallation.id, { config: {} }),
							),
						),
					).toMatchObject({
						_tag: "PluginConflictError",
						reason: { code: "system-plugin", pluginId: exampleSystemPlugin.id },
					});
					expect(yield* fake.invalidatedUsers).toEqual([userId]);
				}),
			testTimeout,
		);
	},
);

layer(
	makeLayer({
		privatePlugins: [configuredPlugin],
		installations: [
			installationRow({
				isHidden: true,
				health: "installing",
				pluginId: configuredPlugin.id,
				config: { region: "eu", token: "stored-secret" },
			}),
		],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"hides foreign installations and rejects enabling an unready installation",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				expect(
					failureOf(
						yield* Effect.exit(service.updateInstallation(userId, "foreign", { sortOrder: 1 })),
					),
				).toMatchObject({
					_tag: "PluginNotFoundError",
					reason: { installationId: "foreign", code: "installation-not-found" },
				});
				expect(
					failureOf(
						yield* Effect.exit(
							service.updateInstallation(userId, configuredInstallation.id, { isHidden: false }),
						),
					),
				).toMatchObject({
					_tag: "PluginConflictError",
					reason: { health: "installing", code: "installation-not-ready" },
				});
			}),
		testTimeout,
	);
});

layer(makeLayer({ installations: [exampleSystemInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"refuses to uninstall a system plugin through the private path",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					yield* fake.loadSystemPlugin(exampleSystemPlugin);
					const failure = failureOf(
						yield* Effect.exit(
							service.uninstallPlugin(userId, exampleSystemInstallation.id, "example-activation"),
						),
					);
					assert(failure instanceof PluginConflictError);
					expect(failure.reason).toEqual<unknown>({
						code: "system-plugin",
						pluginId: exampleSystemPlugin.id,
					});
				}),
			testTimeout,
		);
	},
);

layer(makeLayer())("plugin installation harness", (test) => {
	test.effect(
		"hides private plugins owned by another user",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const failure = failureOf(
					yield* Effect.exit(
						service.uninstallPlugin(userId, "someone-elses-plugin", "unknown-activation"),
					),
				);
				expect(failure).toMatchObject({
					_tag: "PluginNotFoundError",
					reason: { code: "installation-not-found", installationId: "someone-elses-plugin" },
				});
			}),
		testTimeout,
	);
});

layer(makeLayer({ privatePlugins: [privatePlugin], installations: [privateInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"uninstalls a private plugin the caller owns",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					const removed = yield* service.uninstallPlugin(
						userId,
						privateInstallation.id,
						privatePlugin.activationId,
					);
					expect(removed).toEqual<unknown>({
						id: privateInstallation.id,
						pluginId: privatePlugin.id,
					});
					expect(yield* fake.deactivated).toEqual([privatePlugin.id]);
					expect(yield* fake.clearedPendingActivations).toEqual([privatePlugin.id]);
					expect(yield* fake.removed).toEqual([privateInstallation.id]);
					expect(yield* fake.invalidatedUsers).toEqual([userId]);
				}),
			testTimeout,
		);
		test.effect(
			"replays a committed private uninstall without repeating the write",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					const first = yield* service.uninstallPlugin(
						userId,
						privateInstallation.id,
						privatePlugin.activationId,
					);
					expect(
						yield* service.uninstallPlugin(
							userId,
							privateInstallation.id,
							privatePlugin.activationId,
						),
					).toEqual(first);
					expect(yield* fake.removed).toEqual([privateInstallation.id]);
					expect(yield* fake.deactivated).toEqual([privatePlugin.id]);
					expect(yield* fake.retirementEvents).toEqual([
						`fence:${privateInstallation.id}:transaction`,
						`cleanup:${privateInstallation.id}:root`,
						`remove:${privateInstallation.id}:transaction`,
					]);
				}),
			testTimeout,
		);
	},
);

layer(
	makeLayer({
		hasIntegrationReferences: true,
		privatePlugins: [privatePlugin],
		installations: [privateInstallation],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"fences a private uninstall on the exact installation being removed",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const failure = failureOf(
					yield* Effect.exit(
						service.uninstallPlugin(userId, privateInstallation.id, privatePlugin.activationId),
					),
				);
				assert(failure instanceof PluginConflictError);
				expect(failure.reason.code).toBe("integration-referenced");
				expect(yield* fake.integrationFences).toEqual([
					{ pluginId: privatePlugin.id, pluginInstallationId: privateInstallation.id },
				]);
				expect(yield* fake.deactivated).toEqual([]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		hasDefinitionReferences: true,
		privatePlugins: [privatePlugin],
		installations: [privateInstallation],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"keeps a private plugin referenced by persisted definitions",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const failure = failureOf(
					yield* Effect.exit(
						service.uninstallPlugin(userId, privateInstallation.id, privatePlugin.activationId),
					),
				);
				assert(failure instanceof PluginConflictError);
				expect(failure.reason.code).toBe("entity-referenced");
				expect(yield* fake.deactivated).toEqual([]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		hasWorkflowReferences: true,
		privatePlugins: [privatePlugin],
		installations: [privateInstallation],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"tombstones a private installation while accepted workflows retain their pins",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				expect(
					yield* service.uninstallPlugin(
						userId,
						privateInstallation.id,
						privatePlugin.activationId,
					),
				).toEqual<unknown>({ id: privateInstallation.id, pluginId: privatePlugin.id });
				expect(yield* fake.deactivated).toEqual([privatePlugin.id]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		hasSavedViewReferences: true,
		privatePlugins: [privatePlugin],
		installations: [privateInstallation],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"keeps a private plugin with custom views installed",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const failure = failureOf(
					yield* Effect.exit(
						service.uninstallPlugin(userId, privateInstallation.id, privatePlugin.activationId),
					),
				);
				assert(failure instanceof PluginConflictError);
				expect(failure.reason.code).toBe("saved-view-referenced");
				expect(yield* fake.savedViewFences).toEqual([
					{ userId, installationId: privateInstallation.id },
				]);
				expect(yield* fake.deactivated).toEqual([]);
			}),
		testTimeout,
	);
});

const operationScript = {
	...emptySandboxExecutionMetadata,
	name: "Fixture Operation",
	slug: "operation.fixture",
	kind: "operation" as const,
	entry: "backend/operations/operation.sandbox.ts",
};

const operationScriptSource = `import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";

export default defineOperation({
	name: "Fixture Operation",
	slug: "operation.fixture",
	output: Schema.Null,
	input: Schema.Unknown,
	run: () => Effect.succeed({ output: null }),
});
`;

const upgradedOperationManifest: PluginManifest = {
	...configuredManifest,
	scripts: [operationScript],
	metadata: { ...configuredManifest.metadata, version: "2.0.0" },
	operations: [
		{
			input: {},
			auth: "user",
			slug: "run.fixture",
			demoAccess: "allowed",
			output: { type: "null" },
			title: "Fixture operation",
			description: "Run fixture",
			scriptSlug: operationScript.slug,
			hints: { readOnly: true, idempotent: true, destructive: false },
		},
	],
};
const upgradedOperationPlugin = storedPrivatePlugin({
	...upgradedOperationManifest,
	metadata: configuredManifest.metadata,
});
const upgradedOperationInstallation = installationRow({
	pluginId: upgradedOperationPlugin.id,
	config: { region: "us", token: "stored-secret" },
});

layer(
	makeLayer({
		privatePlugins: [upgradedOperationPlugin],
		installations: [upgradedOperationInstallation],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"updates source while retaining plugin, installation, and omitted secret config",
		() => {
			const nextManifest = upgradedOperationManifest;
			const installation = upgradedOperationInstallation;
			return Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const result = yield* service.updatePrivatePlugin(
					recordedAsBuilt(
						withCatalogs({
							userId,
							approver: false,
							manifest: nextManifest,
							config: { region: "ca" },
							source: fixturePluginSource,
							contentHash: upgradedOperationPlugin.contentHash,
							installationId: `${upgradedOperationPlugin.id}-installation`,
							compiledScripts: compiledScriptsFor(nextManifest, {
								[operationScript.entry]: bytes(operationScriptSource),
							}),
						}),
					),
				);

				const persisted = yield* fake.persisted;
				expect(persisted).toHaveLength(1);
				expect(persisted[0]).toMatchObject({
					plugin: { metadata: { version: "2.0.0" } },
					identity: { scope: "user", ownerId: userId },
				});
				expect((yield* fake.updated)[0]).toMatchObject({
					id: installation.id,
					config: { region: "ca", token: "stored-secret" },
				});
				expect(result).toEqual<unknown>({
					status: "active",
					id: installation.id,
					pluginId: upgradedOperationPlugin.id,
				});
				expect(yield* fake.created).toEqual([]);
				expect(yield* fake.healthUpdates).toEqual([]);
				expect(yield* fake.dispatched).toEqual([]);
				expect(yield* fake.retirementEvents).toEqual([]);
				expect(yield* fake.invalidatedUsers).toEqual([userId]);
			});
		},
		testTimeout,
	);
});

layer(makeLayer({ privatePlugins: [configuredPlugin], installations: [configuredInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"rejects changed identity but activates an upgrade needing configuration",
			() => {
				const nextManifest: PluginManifest = {
					...configuredManifest,
					metadata: { ...configuredManifest.metadata, version: "2.0.0" },
					configSchema: {
						...configuredManifest.configSchema,
						fields: {
							...configuredManifest.configSchema.fields,
							endpoint: {
								type: "string",
								validation: { required: true },
								label: { key: "test.endpoint" },
								description: "Required endpoint",
							},
						},
					},
				};
				return Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					const changedSlug = failureOf(
						yield* Effect.exit(
							service.updatePrivatePlugin(
								recordedAsBuilt(
									withCatalogs({
										userId,
										approver: false,
										compiledScripts: [],
										source: fixturePluginSource,
										contentHash: configuredPlugin.contentHash,
										installationId: configuredInstallation.id,
										manifest: {
											...configuredManifest,
											metadata: {
												...configuredManifest.metadata,
												packageId: testPluginPackageId(),
											},
										},
									}),
								),
							),
						),
					);
					expect(changedSlug).toMatchObject({
						_tag: "PluginRequestError",
						reason: { code: "package-id-mismatch" },
					});
					expect(yield* fake.persisted).toEqual([]);

					const invalidConfig = yield* service.updatePrivatePlugin(
						recordedAsBuilt(
							withCatalogs({
								userId,
								approver: false,
								compiledScripts: [],
								manifest: nextManifest,
								source: fixturePluginSource,
								contentHash: configuredPlugin.contentHash,
								installationId: configuredInstallation.id,
							}),
						),
					);
					expect(invalidConfig).toEqual<unknown>({
						status: "active",
						id: configuredInstallation.id,
						pluginId: configuredPlugin.id,
					});
					expect((yield* fake.persisted).map(({ plugin }) => plugin)).toEqual([nextManifest]);
					expect(yield* fake.healthUpdates).toEqual([
						{
							id: configuredInstallation.id,
							health: "needs-configuration",
							healthReason: "Configuration does not match the active package revision",
						},
					]);
					expect(yield* fake.updated).toEqual([]);
				});
			},
			testTimeout,
		);
	},
);

const unconfiguredInstallation = installationRow({
	isHidden: true,
	config: { region: "us" },
	pluginId: configuredPlugin.id,
	health: "needs-configuration",
});

layer(
	makeLayer({
		cleanupFailsOnce: true,
		privatePlugins: [privatePlugin],
		installations: [privateInstallation],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"retries interrupted installation cleanup before recording uninstall or removing the owner",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const fake = yield* FakeInstallationDependencies;
				expect(
					(yield* Effect.exit(
						service.uninstallPlugin(userId, privateInstallation.id, privatePlugin.activationId),
					))._tag,
				).toBe("Failure");
				expect(yield* fake.removed).toEqual([]);
				expect(yield* fake.deactivated).toEqual([]);
				yield* service.uninstallPlugin(userId, privateInstallation.id, privatePlugin.activationId);
				expect(yield* fake.retirementEvents).toEqual([
					`fence:${privateInstallation.id}:transaction`,
					`cleanup:${privateInstallation.id}:root`,
					`fence:${privateInstallation.id}:transaction`,
					`cleanup:${privateInstallation.id}:root`,
					`remove:${privateInstallation.id}:transaction`,
				]);
			}),
		testTimeout,
	);
});

layer(makeLayer({ privatePlugins: [configuredPlugin], installations: [unconfiguredInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"validates reconfiguration before enabling newly compatible definitions",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					expect(
						failureOf(
							yield* Effect.exit(
								service.updateInstallation(userId, configuredInstallation.id, { isHidden: false }),
							),
						),
					).toMatchObject({ _tag: "PluginRequestError", reason: { code: "validation-failed" } });
					expect(yield* fake.updated).toEqual([]);
					const result = yield* service.updateInstallation(userId, configuredInstallation.id, {
						isHidden: false,
						config: { token: "replacement-secret" },
					});
					expect(result).toEqual<unknown>({
						pluginId: configuredPlugin.id,
						id: unconfiguredInstallation.id,
					});
					expect(yield* fake.updated).toEqual([
						{
							sortOrder: 0,
							isHidden: false,
							id: unconfiguredInstallation.id,
							config: { region: "eu", token: "replacement-secret" },
						},
					]);
				}),
			testTimeout,
		);
	},
);

layer(makeLayer({ installations: [exampleSystemInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"rejects package updates for system and foreign plugins",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					yield* fake.loadSystemPlugin(exampleSystemPlugin);

					expect(
						failureOf(
							yield* Effect.exit(
								service.updatePrivatePlugin(
									recordedAsBuilt(
										withCatalogs({
											userId,
											approver: false,
											compiledScripts: [],
											source: fixturePluginSource,
											manifest: exampleSystemPlugin.manifest,
											contentHash: exampleSystemPlugin.contentHash,
											installationId: `${exampleSystemPlugin.id}-installation`,
										}),
									),
								),
							),
						),
					).toMatchObject({
						_tag: "PluginConflictError",
						reason: { code: "system-plugin", pluginId: exampleSystemPlugin.id },
					});
					expect(
						failureOf(
							yield* Effect.exit(
								service.updatePrivatePlugin(
									recordedAsBuilt(
										withCatalogs({
											userId,
											approver: false,
											compiledScripts: [],
											contentHash: "unknown",
											installationId: "foreign",
											source: fixturePluginSource,
											manifest: configuredManifest,
										}),
									),
								),
							),
						),
					).toMatchObject({
						_tag: "PluginNotFoundError",
						reason: { installationId: "foreign", code: "installation-not-found" },
					});
				}),
			testTimeout,
		);
	},
);

layer(makeLayer())("plugin installation harness", (test) => {
	test.effect(
		"rejects an operation referencing an undeclared script slug",
		() => {
			const manifest = privateManifest({
				scripts: [operationScript],
				operations: [
					{
						input: {},
						auth: "user",
						slug: "run.fixture",
						demoAccess: "allowed",
						output: { type: "null" },
						title: "Fixture operation",
						description: "Run fixture",
						scriptSlug: "does-not-exist",
						hints: { readOnly: true, idempotent: true, destructive: false },
					},
				],
			});
			const files = { [operationScript.entry]: bytes(operationScriptSource) };
			return Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const exit = yield* Effect.exit(
					service.installPrivatePlugin(
						recordedAsBuilt(
							withCatalogs({
								userId,
								manifest,
								config: {},
								approver: false,
								source: fixturePluginSource,
								compiledScripts: compiledScriptsFor(manifest, files),
							}),
						),
					),
				);
				const failure = failureOf(exit);
				assert(failure instanceof PluginRequestError);
				assert(failure.reason.code === "validation-failed");
				expect(yield* fake.created).toEqual([]);
			});
		},
		testTimeout,
	);
});

layer(makeLayer())("plugin installation harness", (test) => {
	test.effect(
		"rejects duplicate operation slugs before persistence",
		() => {
			const operation = {
				input: {},
				slug: "run.fixture",
				auth: "user" as const,
				output: { type: "null" },
				title: "Fixture operation",
				description: "Run fixture",
				demoAccess: "allowed" as const,
				scriptSlug: operationScript.slug,
				hints: { readOnly: true, idempotent: true, destructive: false },
			};
			const manifest = privateManifest({
				scripts: [operationScript],
				operations: [operation, operation],
			});
			const files = { [operationScript.entry]: bytes(operationScriptSource) };
			return Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const exit = yield* Effect.exit(
					service.installPrivatePlugin(
						recordedAsBuilt(
							withCatalogs({
								userId,
								manifest,
								config: {},
								approver: false,
								source: fixturePluginSource,
								compiledScripts: compiledScriptsFor(manifest, files),
							}),
						),
					),
				);
				const failure = failureOf(exit);
				assert(failure instanceof PluginRequestError);
				assert(failure.reason.code === "validation-failed");
				expect(yield* fake.created).toEqual([]);
			});
		},
		testTimeout,
	);
});

const operationManifest = privateManifest({
	scripts: [operationScript],
	operations: [
		{
			input: {},
			auth: "user",
			slug: "run.fixture",
			demoAccess: "allowed",
			output: { type: "null" },
			title: "Fixture operation",
			description: "Run fixture",
			scriptSlug: operationScript.slug,
			hints: { readOnly: true, idempotent: true, destructive: false },
		},
	],
});
const operationFiles = { [operationScript.entry]: bytes(operationScriptSource) };
const operationCompiledScripts = compiledScriptsFor(operationManifest, operationFiles);

layer(makeLayer())("plugin installation harness", (test) => {
	test.effect(
		"installs a private package in installing health and dispatches its lifecycle once",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const installed = yield* service.installPrivatePlugin(
					recordedAsBuilt(
						withCatalogs({
							userId,
							config: {},
							approver: false,
							source: fixturePluginSource,
							manifest: operationManifest,
							compiledScripts: operationCompiledScripts,
						}),
					),
				);
				expect(installed).toEqual<unknown>({
					status: "active",
					pluginId: "test/private-fixture-plugin-id",
					activationId: "test/private-fixture-activation",
					id: "test/private-fixture-plugin-id-installation",
				});
				const created = yield* fake.created;
				expect(created).toHaveLength(1);
				expect(created[0]).toMatchObject({ health: "installing" });
				expect(yield* fake.dispatched).toEqual(["test/private-fixture-plugin-id-installation"]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		dispatchFails: true,
		pendingLifecycle: ["test/private-fixture-plugin-id-installation"],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"keeps a failed dispatch pending for reconciliation",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const installed = yield* service.installPrivatePlugin(
					recordedAsBuilt(
						withCatalogs({
							userId,
							config: {},
							approver: false,
							source: fixturePluginSource,
							manifest: operationManifest,
							compiledScripts: operationCompiledScripts,
						}),
					),
				);
				expect(yield* fake.dispatched).toHaveLength(1);
				yield* service.dispatchPendingInstallationLifecycle();
				expect(yield* fake.dispatched).toHaveLength(2);
				expect(yield* fake.healthUpdates).toEqual([]);
				expect(installed).toEqual<unknown>({
					status: "active",
					pluginId: "test/private-fixture-plugin-id",
					activationId: "test/private-fixture-activation",
					id: "test/private-fixture-plugin-id-installation",
				});
			}),
		testTimeout,
	);
});

layer(makeLayer({ privatePlugins: [privatePlugin], installations: [privateInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"accepts user bootstrap declarations for a private package update",
			() => {
				const nextManifest = privateManifest({
					scripts: [bootstrapScript],
					userBootstrap: [userBootstrapEntry],
					metadata: { ...privateManifest().metadata, version: "2.0.0" },
				});
				const files = { [bootstrapScript.entry]: bytes(bootstrapScriptSource) };
				return Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					const updated = yield* service.updatePrivatePlugin(
						recordedAsBuilt(
							withCatalogs({
								userId,
								approver: false,
								manifest: nextManifest,
								source: fixturePluginSource,
								contentHash: privatePlugin.contentHash,
								installationId: privateInstallation.id,
								compiledScripts: compiledScriptsFor(nextManifest, files),
							}),
						),
					);
					expect(updated).toEqual<unknown>({ status: "pending", pluginId: privatePlugin.id });
					expect(yield* fake.dispatched).toEqual([]);
				});
			},
			testTimeout,
		);
	},
);

const shippedConflict = (issue: string) => `Conflicts with the shipped plugin set: ${issue}`;

const sharedImportSource = {
	slug: "shared-source",
	name: { key: "test.shared" },
	requiredPluginConfigKeys: [],
	workflowSlug: "fixture-workflow",
	description: { key: "test.shared-import" },
	inputSchema: { fields: {}, unknownKeys: "strict" as const },
};

const privateInstallationRow = (
	overrides: { readonly pluginName: string } & Partial<PluginPrivateInstallationRow>,
): PluginPrivateInstallationRow => {
	const packageId =
		overrides.packageId ?? overrides.manifest?.metadata.packageId ?? testPluginPackageId();
	return {
		userId,
		packageId,
		health: "ready",
		healthReason: null,
		isInitialized: true,
		incompatibilityReason: null,
		pluginId: `${overrides.pluginName}-plugin-id`,
		installationId: `${overrides.pluginName}-installation`,
		manifest: privateManifest({ metadata: { ...privateManifest().metadata, packageId } }),
		...overrides,
	};
};

const shippedEntry = (overrides: Partial<PluginManifest> = {}) =>
	systemEntry(privateManifest({ ...overrides, metadata: { ...privateManifest().metadata } }));

const shadowedBySlug = privateInstallationRow({
	pluginName: "example",
	packageId: shippedEntry().packageId,
});

layer(
	makeLayer({
		privateInstallations: [shadowedBySlug, privateInstallationRow({ pluginName: "notes" })],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"quarantines exact package identity claims without touching other private records",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				yield* fake.loadSystemPlugin(shippedEntry());
				yield* service.reconcileSystemInstallations();
				expect(yield* fake.healthUpdates).toEqual([
					{
						health: "incompatible",
						id: shadowedBySlug.installationId,
						incompatibilityReason: "package-identity-conflict",
						healthReason: "The package identity is reserved by an active system plugin",
					},
				]);
				expect(yield* fake.invalidatedAll).toHaveLength(1);
				expect(yield* fake.invalidatedUsers).toEqual([userId]);
			}),
		testTimeout,
	);
});

const releasedPlugin = (ryotRelease: string) =>
	storedPrivatePlugin(
		privateManifest({
			ryotRelease,
			metadata: { ...privateManifest().metadata, packageId: testPluginPackageId() },
		}),
	);
const newerPlugin = releasedPlugin("11.3.0");
const unreadablePlugin = releasedPlugin("11.1.0");
const currentPlugin = releasedPlugin("11.2.0");
const unreadableManifests = {
	[unreadablePlugin.id]: { ...unreadablePlugin.manifest, metadata: { slug: 42 } },
};

layer(
	makeLayer({
		retainedManifests: unreadableManifests,
		privatePlugins: [newerPlugin, unreadablePlugin, currentPlugin],
		installations: [newerPlugin, unreadablePlugin, currentPlugin].map(({ id }) =>
			installationRow({ pluginId: id, isInitialized: true }),
		),
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"turns off private plugins whose retained revision this release cannot run",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				yield* service
					.reconcileSystemInstallations()
					.pipe(Effect.provideService(ServerRelease, "11.2.0"));
				expect(yield* fake.healthUpdates).toEqual([
					{ pluginId: newerPlugin.id, incompatibilityReason: "ryot-upgrade-required" },
					{ pluginId: unreadablePlugin.id, incompatibilityReason: "rebuild-required" },
				]);
				expect(yield* fake.invalidatedUsers).toEqual([userId, userId]);
			}),
		testTimeout,
	);
});

const unreadableInstallation = installationRow({
	isInitialized: true,
	health: "incompatible",
	pluginId: unreadablePlugin.id,
	incompatibilityReason: "rebuild-required",
});
const unreadableLayer = (upload?: ReturnType<typeof privateUpload>) =>
	makeLayer({
		...upload,
		privatePlugins: [unreadablePlugin],
		retainedManifests: unreadableManifests,
		installations: [unreadableInstallation],
	});

layer(unreadableLayer())("plugin installation harness", (test) => {
	test.effect(
		"updates a plugin whose retained revision this release can't read from a rebuilt archive",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const result = yield* service.updatePrivatePlugin(
					recordedAsBuilt(
						withCatalogs({
							userId,
							approver: false,
							compiledScripts: [],
							source: fixturePluginSource,
							manifest: unreadablePlugin.manifest,
							contentHash: unreadablePlugin.contentHash,
							installationId: unreadableInstallation.id,
						}),
					),
				);
				expect(result).toEqual<unknown>({
					status: "active",
					pluginId: unreadablePlugin.id,
					id: unreadableInstallation.id,
				});
				expect((yield* fake.persisted).map(({ identity }) => identity)).toEqual([
					{ scope: "user", ownerId: userId, pluginId: unreadablePlugin.id },
				]);
				expect(yield* fake.healthUpdates).toEqual([
					{ health: "ready", healthReason: null, id: unreadableInstallation.id },
				]);
			}),
		testTimeout,
	);
});

layer(unreadableLayer())("plugin installation harness", (test) => {
	test.effect(
		"uninstalls a plugin whose retained revision this release can't read",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				expect(
					yield* service.uninstallPlugin(
						userId,
						unreadableInstallation.id,
						unreadablePlugin.activationId,
					),
				).toEqual<unknown>({ id: unreadableInstallation.id, pluginId: unreadablePlugin.id });
				expect(yield* fake.deactivated).toEqual([unreadablePlugin.id]);
				expect(yield* fake.removed).toEqual([unreadableInstallation.id]);
			}),
		testTimeout,
	);
});

layer(unreadableLayer(privateUpload(privateManifest())))("plugin installation harness", (test) => {
	test.effect(
		"installs another private plugin while one retained revision can't be read",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				expect(
					yield* service.installPrivatePlugin({
						userId,
						config: {},
						approver: false,
						uploadToken: "upload",
					}),
				).toMatchObject({ pluginId: "test/private-fixture-plugin-id" });
			}),
		testTimeout,
	);
});

const surfaceConflictRow = privateInstallationRow({
	pluginName: "notes",
	manifest: privateManifest({
		importSources: [sharedImportSource],
		metadata: { ...privateManifest().metadata, packageId: testPluginPackageId() },
	}),
});
const definitionConflictRow = privateInstallationRow({
	pluginName: "tasks",
	manifest: privateManifest({
		entitySchemas: fixtureManifest().entitySchemas,
		metadata: { ...privateManifest().metadata, packageId: testPluginPackageId() },
	}),
});

layer(makeLayer({ privateInstallations: [surfaceConflictRow, definitionConflictRow] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"keeps independent same-name surfaces and definitions available",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					yield* fake.loadSystemPlugin(
						shippedEntry({
							importSources: [sharedImportSource],
							entitySchemas: fixtureManifest().entitySchemas,
						}),
					);
					yield* service.reconcileSystemInstallations();
					expect(yield* fake.healthUpdates).toEqual([]);
				}),
			testTimeout,
		);
	},
);

const sharedEntity = table("entity", "entity");
const sharedSavedView = {
	sortOrder: 0,
	icon: "folders",
	slug: "shared-view",
	name: { key: "test.shared-view" },
	renderer: { kind: "kernel", name: "results-table" },
	dataSources: {
		queries: { records: rows(sharedEntity, { fields: [field("id", column(sharedEntity, "id"))] }) },
	},
	settings: {
		pageSize: 20,
		entityLink: null,
		rowKeyFields: ["id"],
		sourceName: "records",
		columns: [{ field: "id", displayKind: "text", label: { key: "test.id" } }],
	},
} satisfies PluginManifest["savedViews"][number];
const withSharedSavedView = () =>
	privateManifest({
		savedViews: [sharedSavedView],
		metadata: { ...privateManifest().metadata, packageId: testPluginPackageId() },
	});
const shadowedByView = privateInstallationRow({
	pluginName: "notes",
	manifest: withSharedSavedView(),
});

layer(
	makeLayer({
		privateInstallations: [
			shadowedByView,
			privateInstallationRow({
				health: "failed",
				pluginName: "tasks",
				manifest: withSharedSavedView(),
			}),
		],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"keeps independent same-name saved views available",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				yield* fake.loadSystemPlugin(shippedEntry({ savedViews: [sharedSavedView] }));
				yield* service.reconcileSystemInstallations();
				expect(yield* fake.healthUpdates).toEqual([]);
			}),
		testTimeout,
	);
});

const recoveredInstallation = privateInstallationRow({
	pluginName: "notes",
	health: "incompatible",
	incompatibilityReason: "package-identity-conflict",
	healthReason: "The package identity is reserved by an active system plugin",
});

layer(
	makeLayer({
		privateInstallations: [
			recoveredInstallation,
			privateInstallationRow({
				pluginName: "tasks",
				userId: UserId.make("user-2"),
				installationId: "tasks-installation-other",
			}),
		],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"does not recover quarantine when the conflicting system package is gone",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				yield* service.reconcileSystemInstallations();
				expect(yield* fake.healthUpdates).toEqual([]);
				expect([...(yield* fake.updated), ...(yield* fake.deactivated)]).toEqual([]);
			}),
		testTimeout,
	);
});

const unchangedConflictReason = shippedConflict("Shipped plugins already use the slug 'example'");

layer(
	makeLayer({
		privateInstallations: [
			privateInstallationRow({ health: "failed", pluginName: "example", installationId: "failed" }),
			privateInstallationRow({
				health: "installing",
				pluginName: "example",
				installationId: "installing",
			}),
			privateInstallationRow({
				pluginName: "example",
				health: "needs-configuration",
				installationId: "unconfigured",
			}),
			privateInstallationRow({
				pluginName: "example",
				health: "incompatible",
				healthReason: unchangedConflictReason,
				installationId: "already-incompatible",
			}),
		],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"ignores independent same-name private records in every health state",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				yield* fake.loadSystemPlugin(shippedEntry());
				yield* service.reconcileSystemInstallations();
				expect(yield* fake.healthUpdates).toEqual([]);
			}),
		testTimeout,
	);
});

const pendingLifecycle = ["installation-a", "installation-b", "installation-c"];

layer(makeLayer({ pendingLifecycle, dispatchFailsFor: ["installation-b"] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"dispatches every pending installation and keeps going after a failed dispatch",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					yield* service.dispatchPendingInstallationLifecycle();
					expect([...(yield* fake.dispatched)].sort()).toEqual(pendingLifecycle);
				}),
			testTimeout,
		);
	},
);

const provisionedEveryUser = Array.from(
	{ length: 250 },
	(_, index) => `installation-${String(index).padStart(3, "0")}`,
);

layer(makeLayer({ pendingLifecycle: provisionedEveryUser }))((test) => {
	test.effect("dispatches pending installations past the first page in one sweep", () =>
		Effect.gen(function* () {
			const fake = yield* FakeInstallationDependencies;
			const service = yield* PluginInstallationService;
			yield* service.dispatchPendingInstallationLifecycle();
			expect([...(yield* fake.dispatched)].sort()).toEqual(provisionedEveryUser);
		}),
	);
});

const incompatibleInstallation = installationRow({
	isInitialized: true,
	health: "incompatible",
	pluginId: privatePlugin.id,
	incompatibilityReason: "package-identity-conflict",
	healthReason: shippedConflict("Shipped plugins already use the slug 'private-fixture'"),
});

layer(makeLayer({ privatePlugins: [privatePlugin], installations: [incompatibleInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"clears incompatible health when a private package update succeeds",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					const result = yield* service.updatePrivatePlugin(
						recordedAsBuilt(
							withCatalogs({
								userId,
								approver: false,
								compiledScripts: [],
								source: fixturePluginSource,
								manifest: privatePlugin.manifest,
								contentHash: privatePlugin.contentHash,
								installationId: incompatibleInstallation.id,
							}),
						),
					);
					expect(result).toEqual<unknown>({
						status: "active",
						pluginId: privatePlugin.id,
						id: incompatibleInstallation.id,
					});
					expect(yield* fake.healthUpdates).toEqual([
						{ health: "ready", healthReason: null, id: incompatibleInstallation.id },
					]);
					expect(yield* fake.activationRotations).toEqual([]);
					expect(yield* fake.dispatched).toEqual([]);
				}),
			testTimeout,
		);
	},
);

layer(
	makeLayer({
		privatePlugins: [privatePlugin],
		installations: [
			{ ...incompatibleInstallation, incompatibilityReason: "package-identity-conflict" },
		],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"does not clear quarantine when a declared dependency is unavailable",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const fake = yield* FakeInstallationDependencies;
				const failure = failureOf(
					yield* Effect.exit(
						service.updatePrivatePlugin(
							recordedAsBuilt(
								withCatalogs({
									userId,
									approver: false,
									compiledScripts: [],
									source: fixturePluginSource,
									contentHash: privatePlugin.contentHash,
									installationId: incompatibleInstallation.id,
									manifest: privateManifest({
										dependencies: { missing: { scope: "user", packageId: testPluginPackageId() } },
									}),
								}),
							),
						),
					),
				);
				expect(failure).toMatchObject({
					_tag: "PluginRequestError",
					reason: {
						code: "validation-failed",
						diagnostics: [{ message: stringContaining("is unavailable") }],
					},
				});
				expect(yield* fake.persisted).toEqual([]);
				expect(yield* fake.healthUpdates).toEqual([]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		privatePlugins: [privatePlugin],
		installations: [{ ...incompatibleInstallation, isInitialized: false }],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"recovers incomplete initialization with a fresh activation and the existing lifecycle dispatcher",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const fake = yield* FakeInstallationDependencies;
				const updated = yield* service.updatePrivatePlugin(
					recordedAsBuilt(
						withCatalogs({
							userId,
							approver: false,
							compiledScripts: [],
							source: fixturePluginSource,
							manifest: privatePlugin.manifest,
							contentHash: privatePlugin.contentHash,
							installationId: incompatibleInstallation.id,
						}),
					),
				);
				expect(updated).toEqual<unknown>({
					status: "active",
					pluginId: privatePlugin.id,
					id: incompatibleInstallation.id,
				});
				expect(yield* fake.activationRotations).toEqual([
					{
						ownerId: userId,
						pluginId: privatePlugin.id,
						expectedActivationId: privatePlugin.activationId,
					},
				]);
				expect(yield* fake.healthUpdates).toEqual([
					{ healthReason: null, health: "installing", id: incompatibleInstallation.id },
				]);
				expect(yield* fake.dispatched).toEqual([incompatibleInstallation.id]);
				expect(yield* fake.lifecycleDispatches).toEqual([
					{ activationId: "recovered-activation", installationId: incompatibleInstallation.id },
				]);
				expect((yield* fake.persisted)[0]).toMatchObject({
					plugin: privatePlugin.manifest,
					identity: { pluginId: privatePlugin.id },
				});
			}),
		testTimeout,
	);
});

layer(makeLayer({ privatePlugins: [privatePlugin], installations: [privateInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"uninstalls a private plugin shadowed by a newly shipped slug",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					yield* fake.loadSystemPlugin(
						systemEntry(privateManifest({ metadata: { ...privateManifest().metadata } })),
					);
					const removed = yield* service.uninstallPlugin(
						userId,
						privateInstallation.id,
						privatePlugin.activationId,
					);
					expect(removed).toEqual<unknown>({
						id: privateInstallation.id,
						pluginId: privatePlugin.id,
					});
					expect(yield* fake.deactivated).toEqual([privatePlugin.id]);
					expect(yield* fake.removed).toEqual([privateInstallation.id]);
				}),
			testTimeout,
		);
	},
);

const hiddenQuarantine = {
	...incompatibleInstallation,
	isHidden: true,
	activeConfigRevisionId: "retained-config",
};

layer(makeLayer({ privatePlugins: [privatePlugin], installations: [hiddenQuarantine] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"re-enables an initialized private installation from its retained artifacts without reseeding",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginInstallationService;
					const fake = yield* FakeInstallationDependencies;
					expect(
						yield* service
							.updateInstallation(userId, hiddenQuarantine.id, { isHidden: false })
							.pipe(Effect.provideService(ServerRelease, privatePlugin.manifest.ryotRelease)),
					).toEqual<unknown>({ id: hiddenQuarantine.id, pluginId: privatePlugin.id });
					expect(yield* fake.artifactReadScopes).toEqual(["root"]);
					expect(yield* fake.builds).toEqual([]);
					expect(yield* fake.queuedJobs).toEqual([]);
					expect(yield* fake.updated).toEqual([
						{
							isHidden: false,
							id: hiddenQuarantine.id,
							config: hiddenQuarantine.config,
							sortOrder: hiddenQuarantine.sortOrder,
						},
					]);
					expect(yield* fake.healthUpdates).toEqual([
						{ health: "ready", healthReason: null, id: hiddenQuarantine.id },
					]);
					expect(yield* fake.activationRotations).toEqual([]);
					expect(yield* fake.lifecycleDispatches).toEqual([]);
					expect(yield* fake.persisted).toEqual([]);
					expect(yield* fake.invalidatedUsers).toEqual([userId]);
				}),
			testTimeout,
		);
	},
);

const currentQuarantine = { ...hiddenQuarantine, pluginId: currentPlugin.id };

layer(makeLayer({ privatePlugins: [currentPlugin], installations: [currentQuarantine] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"re-enables a retained revision across releases and queues its rebuild on a later one",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginInstallationService;
					const fake = yield* FakeInstallationDependencies;
					const enable = service.updateInstallation(userId, currentQuarantine.id, {
						isHidden: false,
					});
					yield* enable.pipe(Effect.provideService(ServerRelease, "11.2.0"));
					expect(yield* fake.queuedJobs).toEqual([]);
					expect(
						yield* enable.pipe(Effect.provideService(ServerRelease, "11.3.0")),
					).toEqual<unknown>({ id: currentQuarantine.id, pluginId: currentPlugin.id });
					expect(yield* fake.queuedJobs).toEqual(["plugin-revision-rebuild"]);
					expect(yield* fake.artifactReadScopes).toEqual(["root", "root"]);
					expect(yield* fake.builds).toEqual([]);
				}),
			testTimeout,
		);
	},
);

const upgradeQuarantine = {
	...hiddenQuarantine,
	pluginId: newerPlugin.id,
	incompatibilityReason: "ryot-upgrade-required" as const,
};

layer(makeLayer({ privatePlugins: [newerPlugin], installations: [upgradeQuarantine] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"keeps a plugin off until the running release can run its retained revision",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginInstallationService;
					const fake = yield* FakeInstallationDependencies;
					const enable = service.updateInstallation(userId, upgradeQuarantine.id, {
						isHidden: false,
					});
					assertExitFails(
						yield* Effect.exit(enable.pipe(Effect.provideService(ServerRelease, "11.2.0"))),
						new PluginRequestError({
							reason: { release: "11.3.0", code: "ryot-upgrade-required" },
						}),
					);
					expect(yield* fake.updated).toEqual([]);
					expect(
						yield* enable.pipe(Effect.provideService(ServerRelease, "11.3.0")),
					).toEqual<unknown>({ id: upgradeQuarantine.id, pluginId: newerPlugin.id });
					expect(yield* fake.healthUpdates).toEqual([
						{ health: "ready", healthReason: null, id: upgradeQuarantine.id },
					]);
				}),
			testTimeout,
		);
	},
);

layer(
	makeLayer({
		privatePlugins: [privatePlugin],
		installations: [{ ...hiddenQuarantine, isInitialized: false }],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"re-enables partial initialization under a fresh lifecycle activation while preserving local identity",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const fake = yield* FakeInstallationDependencies;
				expect(
					yield* service.updateInstallation(userId, hiddenQuarantine.id, {
						sortOrder: 7,
						isHidden: false,
					}),
				).toEqual<unknown>({ id: hiddenQuarantine.id, pluginId: privatePlugin.id });
				expect(yield* fake.updated).toEqual([
					{
						sortOrder: 7,
						isHidden: false,
						id: hiddenQuarantine.id,
						config: hiddenQuarantine.config,
					},
				]);
				expect(yield* fake.activationRotations).toEqual([
					{
						ownerId: userId,
						pluginId: privatePlugin.id,
						expectedActivationId: privatePlugin.activationId,
					},
				]);
				expect(yield* fake.healthUpdates).toEqual([
					{ healthReason: null, health: "installing", id: hiddenQuarantine.id },
				]);
				expect(yield* fake.lifecycleDispatches).toEqual([
					{ installationId: hiddenQuarantine.id, activationId: "recovered-activation" },
				]);
				expect(yield* fake.persisted).toEqual([]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		privatePlugins: [privatePlugin],
		installations: [hiddenQuarantine],
		reservedPackageIds: new Set([privatePlugin.packageId]),
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"does not re-enable a private UUID reserved by bundled deployment configuration",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const fake = yield* FakeInstallationDependencies;
				expect(
					failureOf(
						yield* Effect.exit(
							service.updateInstallation(userId, hiddenQuarantine.id, { isHidden: false }),
						),
					),
				).toMatchObject({
					_tag: "PluginConflictError",
					reason: {
						pluginId: privatePlugin.id,
						code: "package-identity-conflict",
						packageId: privatePlugin.packageId,
					},
				});
				expect(yield* fake.updated).toEqual([]);
				expect(yield* fake.healthUpdates).toEqual([]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		privatePlugins: [privatePlugin],
		installations: [hiddenQuarantine],
		systemPackageIdAddedOnLock: privatePlugin.packageId,
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"rechecks system UUID claims after retained archive validation",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const fake = yield* FakeInstallationDependencies;
				expect(
					failureOf(
						yield* Effect.exit(
							service.updateInstallation(userId, hiddenQuarantine.id, { isHidden: false }),
						),
					),
				).toMatchObject({
					_tag: "PluginConflictError",
					reason: { code: "package-identity-conflict" },
				});
				expect(yield* fake.artifactReadScopes).toEqual(["root"]);
				expect(yield* fake.updated).toEqual([]);
				expect(yield* fake.healthUpdates).toEqual([]);
			}),
		testTimeout,
	);
});

for (const changed of [
	{ currentPrivatePluginOnLock: { ...privatePlugin, contentHash: "changed-source" } },
	{ currentPrivatePluginOnLock: { ...privatePlugin, activationId: "changed-activation" } },
	{ currentInstallationOnLock: { ...hiddenQuarantine, activeConfigRevisionId: "changed-config" } },
	{ currentInstallationOnLock: { ...hiddenQuarantine, incompatibilityReason: null } },
	{ currentInstallationOnLock: { ...hiddenQuarantine, isInitialized: false } },
	{ activeRevisionChanged: true },
]) {
	layer(
		makeLayer({ ...changed, privatePlugins: [privatePlugin], installations: [hiddenQuarantine] }),
	)("plugin installation harness", (test) => {
		test.effect(
			`rejects changed retained recovery proof ${Object.keys(changed).join()}`,
			() =>
				Effect.gen(function* () {
					const service = yield* PluginInstallationService;
					const fake = yield* FakeInstallationDependencies;
					expect(
						failureOf(
							yield* Effect.exit(
								service.updateInstallation(userId, hiddenQuarantine.id, { isHidden: false }),
							),
						),
					).toMatchObject({
						_tag: "PluginConflictError",
						reason: { code: "source-revision-stale" },
					});
					expect(yield* fake.updated).toEqual([]);
					expect(yield* fake.healthUpdates).toEqual([]);
					expect(yield* fake.activationRotations).toEqual([]);
				}),
			testTimeout,
		);
	});
}

layer(
	makeLayer({
		privatePlugins: [privatePlugin],
		installations: [hiddenQuarantine],
		retainedArtifacts: {
			catalogs: manifestCatalogs(privateManifest()),
			compiledScripts: [{ javascript: "export {};", entry: "unexpected.sandbox.js" }],
		},
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"does not clear quarantine when retained compiled artifacts disagree with the manifest",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const fake = yield* FakeInstallationDependencies;
				expect(
					failureOf(
						yield* Effect.exit(
							service.updateInstallation(userId, hiddenQuarantine.id, { isHidden: false }),
						),
					),
				).toMatchObject({ _tag: "PluginRequestError", reason: { code: "validation-failed" } });
				expect(yield* fake.artifactReadScopes).toEqual(["root"]);
				expect(yield* fake.updated).toEqual([]);
				expect(yield* fake.healthUpdates).toEqual([]);
			}),
		testTimeout,
	);
});

const configuredQuarantine = {
	...configuredInstallation,
	isHidden: true,
	health: "incompatible" as const,
	incompatibilityReason: "package-identity-conflict" as const,
};
layer(
	makeLayer({
		privatePlugins: [configuredPlugin],
		installations: [configuredQuarantine],
		reservedPackageIds: new Set([configuredPlugin.packageId]),
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"allows hide and config patches without recovering a quarantined installation",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const fake = yield* FakeInstallationDependencies;
				expect(
					yield* service.updateInstallation(userId, configuredQuarantine.id, {
						isHidden: true,
						config: { region: "ca" },
					}),
				).toEqual<unknown>({ id: configuredQuarantine.id, pluginId: configuredPlugin.id });
				expect(yield* fake.updated).toEqual([
					{
						isHidden: true,
						id: configuredQuarantine.id,
						sortOrder: configuredQuarantine.sortOrder,
						config: { region: "ca", token: "stored-secret" },
					},
				]);
				expect(yield* fake.artifactReadScopes).toEqual([]);
				expect(yield* fake.healthUpdates).toEqual([]);
				expect(yield* fake.activationRotations).toEqual([]);
				expect(yield* fake.lifecycleDispatches).toEqual([]);
			}),
		testTimeout,
	);
});

layer(makeLayer({ privatePlugins: [privatePlugin], installations: [hiddenQuarantine] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"allows a compatible initialized package update to recover without changing installation identity",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginInstallationService;
					const fake = yield* FakeInstallationDependencies;
					const manifest = {
						...privatePlugin.manifest,
						metadata: { ...privatePlugin.manifest.metadata, version: "2.0.0" },
					};
					expect(
						yield* service.updatePrivatePlugin(
							recordedAsBuilt(
								withCatalogs({
									userId,
									manifest,
									approver: false,
									compiledScripts: [],
									source: fixturePluginSource,
									installationId: hiddenQuarantine.id,
									contentHash: privatePlugin.contentHash,
								}),
							),
						),
					).toEqual<unknown>({
						status: "active",
						id: hiddenQuarantine.id,
						pluginId: privatePlugin.id,
					});
					expect((yield* fake.persisted)[0]).toMatchObject({
						identity: { pluginId: privatePlugin.id },
						plugin: { metadata: { version: "2.0.0", packageId: privatePlugin.packageId } },
					});
					expect(yield* fake.healthUpdates).toEqual([
						{ health: "ready", healthReason: null, id: hiddenQuarantine.id },
					]);
					expect(yield* fake.activationRotations).toEqual([]);
					expect(yield* fake.lifecycleDispatches).toEqual([]);
				}),
			testTimeout,
		);
	},
);
