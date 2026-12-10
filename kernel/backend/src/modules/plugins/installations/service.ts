import { DbError } from "@ryot-io/contract/errors";
import {
	contactsEnteredServers,
	manifestTexts,
	type PluginManifest,
	pluginNetworkAccess,
} from "@ryot-io/contract/modules/plugins/manifest";
import { pluginManifestCompatibility } from "@ryot-io/contract/modules/plugins/manifest-upgrade";
import {
	PluginConflictError,
	type PluginHomeViewSelection,
	PluginNotFoundError,
	PluginRequestError,
	type UpdatePluginInstallationBody,
	type UpdatePrivatePluginBody,
} from "@ryot-io/contract/modules/plugins/schemas";
import { KernelSavedViewRendererName } from "@ryot-io/contract/modules/saved-views/schemas";
import { PluginId, UserId } from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { retainPropertySecrets } from "@ryot-io/contract/schema/property-secrets";
import { formatPropertyIssues } from "@ryot-io/contract/schema/property-validation";
import { parseAppSchemaProperties } from "@ryot-io/contract/schema/property-values";
import { buildValidatedDefinitionSnapshot } from "@ryot-io/definitions/definition-set";
import { definitionSourceFromSnapshot } from "@ryot-io/definitions/snapshot";
import { mergeManifestDefinitions } from "@ryot-io/definitions/source";
import { readPluginArchiveStream } from "@ryot-io/plugin-archive";
import { PluginBuildFailure, PluginBuildUnavailable } from "@ryot-io/plugin-build/diagnostics";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { Context, Effect, Layer, Result, Schema } from "effect";

import {
	ManagedAssetReferenceLocker,
	type OwnedManagedAssetPropertyRecord,
} from "#lib/domain/managed-asset-writes";
import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { UploadIntentsService } from "#modules/assets/uploads/intents";
import { DefinitionRepository } from "#modules/definitions/repository";
import { AccountAdmission } from "#modules/mutations/account-admission";
import { ServerRelease } from "#platform/build-info";
import { DatabaseSession } from "#platform/db/session";
import { EntitlementService } from "#platform/entitlements";
import { JobQueue } from "#platform/jobs/queue";

import { PluginSourceBuilder } from "../builds/builder";
import { queueStaleBuildRebuild } from "../builds/rebuild-queue";
import { PluginCatalogInvalidator, userCatalogTransaction } from "../catalog/events";
import { PluginSavedViewReferences } from "../catalog/saved-view-references";
import { isPluginConfigTooLarge, pluginConfigTooLargeMessage } from "../configuration/revisions";
import { PluginIngestionFence } from "../packages/ingestion-fence";
import { PluginIngestionLock } from "../packages/ingestion-lock";
import {
	PluginIngestionRetirement,
	quarantinePackageConflicts,
	retireQuarantinedInstallations,
} from "../packages/ingestion-retirement";
import {
	archiveSource,
	normalizePluginPackage,
	normalizePluginSource,
	type StructurablePluginFailure,
	structurePluginFailure,
} from "../packages/pipeline";
import { PluginRepository, type UnreadablePrivatePlugin } from "../packages/repository";
import { validateAdditiveSchemaEvolution } from "../packages/schema-evolution";
import type {
	BuiltPluginPackage,
	NormalizedPlugin,
	PluginSourceFiles,
	StoredPlugin,
	StoredPluginIdentity,
} from "../packages/types";
import {
	incompatibleRevisionConflict,
	PluginValidationError,
	retainedManifestIncompatibility,
	validatePluginExecutableScripts,
	validatePluginManifestPolicy,
	validatePluginManifestReferences,
	validatePluginScriptEntries,
} from "../packages/validation";
import { PluginUserSettingsWriter } from "../preferences/user-settings-writer";
import { PluginInstallationLifecycleDispatcher } from "./job";
import { PluginInstallationRepository, type PluginInstallationRow } from "./repository";

type PrivatePluginPackageInput = BuiltPluginPackage | { readonly uploadToken: string };

type HomeSavedViewTarget = NonNullable<
	Effect.Success<ReturnType<PluginInstallationRepository["Service"]["findHomeSavedView"]>>
>;

type InstallPrivatePluginInput = PrivatePluginPackageInput & {
	readonly userId: UserId;
	readonly config: Record<string, unknown>;
};

type DecodedInstallPrivatePluginInput = BuiltPluginPackage & {
	readonly userId: UserId;
	readonly config: Record<string, unknown>;
};

type UpdatePrivatePluginInput = PrivatePluginPackageInput &
	Omit<UpdatePrivatePluginBody, "uploadToken"> & {
		readonly userId: UserId;
		readonly installationId: string;
	};

const REBUILD_BATCH_SIZE = 100;

// Every refusal means the source can't become a revision for this release, except a plugin that
// changed or went away meanwhile, and a builder or database that could not run.
const isRebuildFailure = (error: unknown) =>
	!(
		error instanceof DbError ||
		error instanceof PluginNotFoundError ||
		error instanceof PluginBuildUnavailable ||
		(error instanceof PluginConflictError && error.reason.code === "source-revision-stale")
	);

const isUsableHomeSavedView = (
	target: HomeSavedViewTarget,
	pluginsById: ReadonlyMap<string, Pick<StoredPlugin, "manifest">>,
) => {
	if (target.view.isHidden) {
		return false;
	}
	if (target.view.renderer.kind === "page") {
		return true;
	}
	if (target.view.renderer.kind === "kernel") {
		return Schema.is(KernelSavedViewRendererName)(target.view.renderer.name);
	}
	return (
		pluginsById.get(target.view.renderer.pluginId)?.manifest.client?.exports?.[
			target.view.renderer.exportName
		]?.kind === "page"
	);
};

const structureOwnedPluginFailure = <A, R>(
	effect: Effect.Effect<A, PluginNotFoundError | StructurablePluginFailure, R>,
) =>
	effect.pipe(
		Effect.map((value) => ({ value, found: true as const })),
		Effect.catchTag("PluginNotFoundError", (error) =>
			Effect.succeed({ error, found: false as const }),
		),
		structurePluginFailure,
		Effect.flatMap((result) =>
			result.found ? Effect.succeed(result.value) : Effect.fail(result.error),
		),
	);

const buildEffectiveDefinitions = (
	systemDefinitions: Parameters<typeof definitionSourceFromSnapshot>[0],
	plugins: ReadonlyArray<{ readonly id: string; readonly manifest: PluginManifest }>,
	candidate: { readonly id: string; readonly manifest: PluginManifest },
	systemPlugins: ReadonlyArray<{ readonly id: string; readonly manifest: PluginManifest }>,
) =>
	Effect.try({
		catch: (error) =>
			new PluginValidationError({
				issues: [error instanceof Error ? error.message : String(error)],
			}),
		try: () => {
			const source = mergeManifestDefinitions(definitionSourceFromSnapshot(systemDefinitions), [
				...plugins,
				candidate,
			]);
			return buildValidatedDefinitionSnapshot(
				source,
				[
					...systemPlugins.map((plugin) => ({ ...plugin, scope: "system" as const })),
					...plugins.map((plugin) => ({ ...plugin, scope: "user" as const })),
					{ ...candidate, scope: "user" },
				],
				{ scope: "user", pluginIds: new Set([candidate.id]) },
			);
		},
	});

export class PluginInstallationService extends Context.Service<PluginInstallationService>()(
	"@ryot-io/kernel-backend/modules/plugins/installations/service/PluginInstallationService",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const assetReferences = yield* ManagedAssetReferenceLocker.make;
			const lockSettingsAssetReferences = (record: OwnedManagedAssetPropertyRecord) =>
				assetReferences
					.lock([record])
					.pipe(
						Effect.catchTag(
							"ManagedAssetReferenceRejected",
							() => new PluginRequestError({ reason: { code: "asset-forbidden" } }),
						),
					);
			const admission = yield* AccountAdmission.make;
			const repository = yield* PluginRepository;
			const definitions = yield* DefinitionRepository;
			const ingestionLock = yield* PluginIngestionLock;
			const ingestionRetirement = yield* PluginIngestionRetirement;
			const uploadIntents = yield* UploadIntentsService;
			const objectStorage = yield* ObjectStorageService;
			const invalidator = yield* PluginCatalogInvalidator;
			const transaction = userCatalogTransaction(database, invalidator);
			const installations = yield* PluginInstallationRepository;
			const userSettings = yield* PluginUserSettingsWriter;
			const savedViewReferences = yield* PluginSavedViewReferences;
			const lifecycleDispatcher = yield* PluginInstallationLifecycleDispatcher;
			const entitlements = yield* EntitlementService;
			const builder = yield* PluginSourceBuilder;
			const jobs = yield* JobQueue;
			const assertPackageAvailable = Effect.fn("PluginInstallationService.assertPackageAvailable")(
				function* (manifest: PluginManifest, pluginId?: PluginId) {
					const reserved = yield* ingestionLock.reservedSystemPackageIds();
					if (reserved.has(manifest.metadata.packageId)) {
						if (pluginId) {
							return yield* new PluginConflictError({
								reason: {
									pluginId,
									code: "package-identity-conflict",
									packageId: manifest.metadata.packageId,
								},
							});
						}
						return yield* new PluginRequestError({
							reason: { code: "reserved-system-identity", packageId: manifest.metadata.packageId },
						});
					}
					return reserved;
				},
			);
			const findOwnedTarget = Effect.fn("PluginInstallationService.findOwnedTarget")(function* (
				userId: UserId,
				installationId: string,
			) {
				const state = yield* installations.findById(installationId);
				if (!state || state.userId !== userId) {
					return yield* new PluginNotFoundError({
						reason: { installationId, code: "installation-not-found" },
					});
				}
				const plugin =
					state.pluginScope === "system"
						? yield* repository.findActiveSystemPluginById(state.pluginId)
						: yield* repository.findPrivateTargetForUser(state.pluginId, userId);
				const installation = yield* installations.findByUserAndPlugin(userId, state.pluginId);
				if (!plugin || !installation || installation.id !== installationId) {
					return yield* new PluginNotFoundError({
						reason: { installationId, code: "installation-not-found" },
					});
				}
				return { plugin, installation };
			});
			const findOwnedInstallation = Effect.fn("PluginInstallationService.findOwnedInstallation")(
				function* (userId: UserId, installationId: string) {
					const { plugin, installation } = yield* findOwnedTarget(userId, installationId);
					if ("unreadable" in plugin) {
						return yield* plugin.unreadable;
					}
					return { plugin, installation };
				},
			);
			const validateDependencies = Effect.fn("PluginInstallationService.validateDependencies")(
				function* (plugin: NormalizedPlugin, userId: UserId) {
					const references = Object.values(plugin.manifest.dependencies ?? {});
					if (references.length === 0) {
						return yield* Effect.void;
					}
					const usable = new Set(
						(yield* installations.listForUser(userId))
							.filter((state) => state.health === "ready" && !state.isHidden)
							.map(({ pluginId }) => pluginId),
					);
					const system = yield* repository.listActiveSystemPlugins();
					const privatePlugins = yield* repository.listPrivateForUser(userId);
					for (const reference of references) {
						const target = (reference.scope === "system" ? system : privatePlugins).find(
							({ packageId }) => packageId === reference.packageId,
						);
						if (!target || !usable.has(target.id)) {
							return yield* new PluginValidationError({
								issues: [`Dependency ${reference.scope}/${reference.packageId} is unavailable`],
							});
						}
						for (const imported of plugin.compiledClient?.imports ?? []) {
							if (
								imported.reference.packageId === reference.packageId &&
								imported.reference.scope === reference.scope &&
								!Object.hasOwn(target.manifest.client?.exports ?? {}, imported.exportName)
							) {
								return yield* new PluginValidationError({
									issues: [
										`Dependency ${reference.scope}/${reference.packageId} does not export ${imported.exportName}`,
									],
								});
							}
						}
					}
					return yield* Effect.void;
				},
			);

			// Private plugins always build from their source; an archive's cache is never trusted.
			const buildPrivatePackage = Effect.fn("PluginInstallationService.buildPrivatePackage")(
				function* (userId: UserId, source: PluginSourceFiles, ryotRelease: string) {
					const { pluginPackage } = yield* builder.build({
						ryotRelease,
						owner: userId,
						tree: source.files,
						lane: "interactive",
					});
					const built: BuiltPluginPackage = { ...pluginPackage, source };
					return built;
				},
			);

			const openPluginArchive = (
				locator: Parameters<typeof objectStorage.openObject>[0],
				userId: UserId,
			) =>
				Effect.flatMap(
					Effect.zip(objectStorage.openObject(locator), ServerRelease),
					([stream, release]) =>
						readPluginArchiveStream(stream, release, { ignoreCache: true }).pipe(
							Effect.flatMap((archive) =>
								buildPrivatePackage(
									userId,
									{ files: archive.source, hash: archive.sourceHash },
									release,
								),
							),
						),
				);

			const withPrivatePluginPackage = <A, E, R>(
				input: PrivatePluginPackageInput,
				userId: UserId,
				consume: (pluginPackage: BuiltPluginPackage) => Effect.Effect<A, E, R>,
			) => {
				if (!("uploadToken" in input)) {
					return consume(input);
				}
				return uploadIntents
					.claimTemporaryUpload(
						input.uploadToken,
						userId,
						`plugin-package:${sha256Hex(input.uploadToken)}`,
					)
					.pipe(
						Effect.flatMap((claimed) =>
							openPluginArchive(claimed.locator, userId).pipe(
								Effect.flatMap(consume),
								Effect.ensuring(
									uploadIntents.deleteTemporaryUpload(claimed.intentId).pipe(Effect.ignore),
								),
							),
						),
					);
			};

			const resolveConfig = Effect.fn("PluginInstallationService.resolveConfig")(function* (
				manifest: PluginManifest,
				stored: Readonly<Record<string, unknown>>,
				config: undefined | Readonly<Record<string, unknown>>,
			) {
				const resolved = yield* parseAppSchemaProperties({
					kind: "Plugin config",
					propertiesSchema: manifest.configSchema,
					properties:
						config === undefined
							? stored
							: retainPropertySecrets(manifest.configSchema, stored, config),
				}).pipe(
					Effect.mapError(
						(error) =>
							new PluginValidationError({
								issues: [`Plugin config is invalid: ${formatPropertyIssues(error.issues)}`],
							}),
					),
				);
				if (isPluginConfigTooLarge(resolved)) {
					return yield* new PluginValidationError({ issues: [pluginConfigTooLargeMessage] });
				}
				return resolved;
			});
			const savePrivateInstallation = Effect.fn(
				"PluginInstallationService.savePrivateInstallation",
			)(function* (
				userId: UserId,
				plugin: StoredPluginIdentity,
				installation: PluginInstallationRow,
				values: Pick<
					Parameters<typeof installations.updateState>[0],
					"config" | "isHidden" | "sortOrder"
				>,
			) {
				const state = yield* installations.updateState({ ...values, id: installation.id });
				if (!state) {
					return yield* new PluginNotFoundError({
						reason: { code: "plugin-not-found", pluginId: PluginId.make(plugin.id) },
					});
				}
				if (installation.health !== "incompatible") {
					return { id: state.id, lifecycle: null };
				}
				const activationId = installation.isInitialized
					? plugin.activationId
					: yield* repository.rotatePrivateActivation({
							ownerId: userId,
							pluginId: plugin.id,
							expectedActivationId: plugin.activationId,
						});
				yield* installations.updateHealth({
					healthReason: null,
					id: installation.id,
					health: installation.isInitialized ? "ready" : "installing",
				});
				return {
					id: state.id,
					lifecycle: installation.isInitialized ? null : { activationId, installationId: state.id },
				};
			});
			const dispatchRecoveryLifecycle = Effect.fn(
				"PluginInstallationService.dispatchRecoveryLifecycle",
			)(
				(
					input: NonNullable<
						Effect.Success<ReturnType<typeof savePrivateInstallation>>["lifecycle"]
					>,
				) =>
					lifecycleDispatcher
						.dispatch(input)
						.pipe(
							Effect.catchCause((cause) =>
								Effect.logError("plugin initialization recovery dispatch failed", cause),
							),
						),
			);
			const validateCandidate = Effect.fn("PluginInstallationService.validateCandidate")(function* (
				userId: UserId,
				source: Effect.Success<ReturnType<typeof normalizePluginSource>>,
				target?: StoredPlugin | UnreadablePrivatePlugin,
			) {
				const { manifest } = source;
				const packageId = manifest.metadata.packageId;
				const pluginId = target === undefined ? undefined : PluginId.make(target.id);
				if (target !== undefined && packageId !== target.packageId) {
					return yield* new PluginRequestError({
						reason: {
							packageId,
							code: "package-id-mismatch",
							pluginId: PluginId.make(target.id),
							expectedPackageId: target.packageId,
						},
					});
				}
				yield* validatePluginManifestPolicy(manifest, {
					scope: "user",
					systemPackageIds: yield* assertPackageAvailable(manifest, pluginId),
				});
				yield* validatePluginScriptEntries(manifest);
				if (target === undefined) {
					const claimed = yield* repository.findPrivateByPackageIdForUser(packageId, userId);
					if (claimed && claimed.status !== "inactive") {
						return yield* new PluginConflictError({
							reason: { packageId, code: "already-installed" },
						});
					}
				}
				yield* buildEffectiveDefinitions(
					yield* definitions.getGlobalSnapshot,
					(yield* repository.listPrivateForUser(userId)).filter(
						(candidate) => candidate.id !== target?.id,
					),
					{ manifest, id: target?.id ?? "private-plugin-candidate" },
					yield* repository.listActiveSystemPlugins(),
				);
				yield* validatePluginManifestReferences(manifest);
				if (target !== undefined && "manifest" in target) {
					yield* validateAdditiveSchemaEvolution(target.manifest, manifest);
				}
				const normalized = normalizePluginPackage(source);
				yield* validatePluginExecutableScripts(normalized);
				return normalized;
			});
			const findPrivateTarget = Effect.fn("PluginInstallationService.findPrivateTarget")(function* (
				userId: UserId,
				installationId: string,
			) {
				const selected = yield* findOwnedTarget(userId, installationId);
				if (selected.plugin.scope === "system") {
					return yield* new PluginConflictError({
						reason: { code: "system-plugin", pluginId: PluginId.make(selected.plugin.id) },
					});
				}
				return selected;
			});
			const validateRetainedRecovery = Effect.fn(
				"PluginInstallationService.validateRetainedRecovery",
			)(function* (
				userId: UserId,
				selected: Effect.Success<ReturnType<typeof findOwnedInstallation>>,
			) {
				const { plugin } = selected;
				const compatibility = pluginManifestCompatibility(plugin.manifest, yield* ServerRelease);
				if (compatibility.code !== "compatible") {
					return yield* new PluginRequestError({ reason: compatibility });
				}
				const artifacts = yield* repository.listCompiledPackageArtifacts(plugin.id);
				const source = yield* normalizePluginSource(plugin.manifest, {
					...artifacts,
					manifest: artifacts.recordedManifest,
				});
				if (source.contentHash !== plugin.contentHash) {
					return yield* new PluginConflictError({
						reason: { code: "source-revision-stale", pluginId: PluginId.make(plugin.id) },
					});
				}
				return yield* validateCandidate(userId, source, plugin);
			});

			const provisionSystemInstallations = Effect.fn(
				"PluginInstallationService.provisionSystemInstallations",
			)((accountUserId: UserId) =>
				database.transaction(
					admission
						.admitAccount(accountUserId)
						.pipe(Effect.andThen(installations.provisionSystemInstallationsForUser(accountUserId))),
				),
			);

			const reconcilePrivateConflicts = Effect.fn(
				"PluginInstallationService.reconcilePrivateConflicts",
			)(function* () {
				const quarantined = yield* database.transaction(
					Effect.gen(function* () {
						yield* repository.lockIngestion();
						const conflicts = [];
						for (const plugin of yield* repository.listActiveSystemPlugins()) {
							conflicts.push(
								...(yield* quarantinePackageConflicts(
									installations,
									invalidator,
									plugin.packageId,
								)),
							);
						}
						return conflicts;
					}),
				);
				yield* retireQuarantinedInstallations(ingestionRetirement, quarantined);
			});

			// A retained revision's compatibility changes only with the server's release, so boot checks
			// each one once and turns off the installations this release can't run.
			const quarantineIncompatibleRevisions = Effect.fn(
				"PluginInstallationService.quarantineIncompatibleRevisions",
			)(function* () {
				const release = yield* ServerRelease;
				for (const pluginId of yield* repository.listPrivatePluginIds()) {
					yield* database.transaction(
						Effect.gen(function* () {
							yield* repository.lockIngestion();
							const incompatibility = retainedManifestIncompatibility(
								yield* repository.findActiveRetainedManifest(pluginId),
								release,
							);
							if (incompatibility === undefined) {
								return;
							}
							const quarantined = yield* installations.quarantineIncompatibleRevision(
								pluginId,
								incompatibility.code,
							);
							for (const installation of quarantined) {
								yield* invalidator.user(UserId.make(installation.userId));
							}
						}),
					);
				}
			});

			const reconcileSystemInstallations = Effect.fn(
				"PluginInstallationService.reconcileSystemInstallations",
			)(function* () {
				yield* database.transaction(
					installations
						.provisionSystemInstallationsForAllUsers()
						.pipe(Effect.andThen(invalidator.all)),
				);
				yield* reconcilePrivateConflicts();
				yield* quarantineIncompatibleRevisions();
			});

			const dispatchPendingInstallationLifecycle = Effect.fn(
				"PluginInstallationService.dispatchPendingInstallationLifecycle",
			)(function* () {
				// Dispatching only starts each workflow, and installations stay pending until theirs
				// finishes, so one sweep pages past them: a system plugin provisions every user at once.
				let after: string | undefined;
				for (;;) {
					const pending = yield* installations.listPendingLifecycle(100, after);
					yield* Effect.forEach(
						pending,
						(installation) =>
							lifecycleDispatcher
								.dispatch(installation)
								.pipe(
									Effect.catchCause((cause) =>
										Effect.logError("plugin installation lifecycle sweep failed", cause).pipe(
											Effect.annotateLogs({ installationId: installation.installationId }),
										),
									),
								),
						{ discard: true, concurrency: 4 },
					);
					const last = pending.at(-1);
					if (pending.length < 100 || last === undefined) {
						return;
					}
					after = last.installationId;
				}
			});

			const setHomeView = Effect.fn("PluginInstallationService.setHomeView")(function* (
				userId: UserId,
				installationId: string,
				payload: PluginHomeViewSelection,
			) {
				const { plugin, installation: state } = yield* findOwnedInstallation(
					userId,
					installationId,
				);
				const pluginId = PluginId.make(plugin.id);
				const updated = yield* transaction(
					userId,
					Effect.gen(function* () {
						yield* repository.lockIngestionForUser(userId);
						yield* findOwnedInstallation(userId, installationId);
						yield* database.acquireUserWriteLock(userId);
						const usablePluginIds = new Set(
							(yield* installations.listForUser(userId))
								.filter((candidate) => candidate.health === "ready" && !candidate.isHidden)
								.map((candidate) => candidate.pluginId),
						);
						const rendererPlugins = new Map(
							[
								...(yield* repository.listActiveSystemPlugins()),
								...(yield* repository.listPrivateForUser(userId)),
							]
								.filter((candidate) => usablePluginIds.has(candidate.id))
								.map((candidate) => [candidate.id, candidate]),
						);
						if (payload.savedView !== null) {
							const target = yield* installations.findHomeSavedView(userId, payload.savedView);
							if (!target) {
								return yield* new PluginRequestError({
									reason: { code: "home-view-not-found", reference: payload.savedView },
								});
							}
							if (target.view.isHidden) {
								return yield* new PluginRequestError({
									reason: { code: "home-view-hidden", reference: payload.savedView },
								});
							}
							if (!isUsableHomeSavedView(target, rendererPlugins)) {
								return yield* new PluginRequestError({
									reason: { reference: payload.savedView, code: "home-view-renderer-unavailable" },
								});
							}
						}
						return yield* installations.setHomeSavedView(userId, state.id, payload.savedView);
					}),
				);
				if (!updated) {
					return yield* new PluginNotFoundError({ reason: { pluginId, code: "plugin-not-found" } });
				}
				return payload;
			});

			const dispatchInstallationLifecycle = Effect.fn(
				"PluginInstallationService.dispatchInstallationLifecycle",
			)(function* (state: PluginInstallationRow, activationId: string) {
				const dispatched = yield* Effect.result(
					lifecycleDispatcher.dispatch({ activationId, installationId: state.id }),
				);
				if (Result.isSuccess(dispatched)) {
					return state;
				}
				yield* Effect.logError("plugin installation lifecycle dispatch failed").pipe(
					Effect.annotateLogs({ installationId: state.id }),
				);
				return state;
			});

			const installPrivateUnlocked = Effect.fn("PluginInstallationService.installPrivateUnlocked")(
				function* (input: DecodedInstallPrivatePluginInput) {
					const normalized = yield* validateCandidate(
						input.userId,
						yield* normalizePluginSource(input.manifest, archiveSource(input)),
					);
					const { manifest } = normalized;
					const packageId = manifest.metadata.packageId;
					const systemPlugins = yield* repository.listActiveSystemPlugins();
					const config = yield* resolveConfig(manifest, {}, input.config);
					const installed = yield* Effect.uninterruptible(
						transaction(
							input.userId,
							Effect.gen(function* () {
								yield* repository.lockIngestionForUser(input.userId);
								yield* lockSettingsAssetReferences({
									properties: config,
									ownerUserId: input.userId,
									propertiesSchema: manifest.configSchema,
								});
								yield* assertPackageAvailable(manifest);
								const currentClaim = yield* repository.findPrivateByPackageIdForUser(
									packageId,
									input.userId,
								);
								if (currentClaim && currentClaim.status !== "inactive") {
									return yield* new PluginConflictError({
										reason: { packageId, code: "already-installed" },
									});
								}
								yield* validateDependencies(normalized, input.userId);
								const pluginId = yield* ingestionLock.persistUserPlugin(normalized, {
									scope: "user",
									ownerId: input.userId,
								});
								const existing = yield* installations.findByUserAndPlugin(input.userId, pluginId);
								const current = yield* installations.listForUser(input.userId);
								const sortOrder =
									existing?.sortOrder ??
									Math.max(
										systemPlugins.length - 1,
										...current.map(({ sortOrder: order }) => order),
									) + 1;
								const existingState = yield* installations.upsertState({
									config,
									pluginId,
									sortOrder,
									isHidden: false,
									health: "installing",
									userId: input.userId,
								});
								if (!existingState) {
									return yield* new DbError({
										message: "Plugin installation upsert returned no row",
									});
								}
								const active = yield* repository.findPrivateByIdForUser(pluginId, input.userId);
								if (!active) {
									return yield* new DbError({ message: "Installed plugin is not active" });
								}
								return { state: existingState, activationId: active.activationId };
							}),
						),
					);
					yield* dispatchInstallationLifecycle(installed.state, installed.activationId);
					return {
						id: installed.state.id,
						contentHash: normalized.contentHash,
						activationId: installed.activationId,
						pluginId: PluginId.make(installed.state.pluginId),
					};
				},
			);

			const installPrivatePlugin = Effect.fn("PluginInstallationService.installPrivatePlugin")(
				(input: InstallPrivatePluginInput) =>
					entitlements.require("pro").pipe(
						Effect.andThen(
							withPrivatePluginPackage(input, input.userId, (pluginPackage) =>
								installPrivateUnlocked({
									...pluginPackage,
									userId: input.userId,
									config: input.config,
								}),
							).pipe(
								Effect.map(({ id, pluginId, activationId }) => ({ id, pluginId, activationId })),
								structurePluginFailure,
							),
						),
					),
			);

			const inspectPrivatePlugin = Effect.fn("PluginInstallationService.inspectPrivatePlugin")(
				(input: {
					readonly userId: UserId;
					readonly uploadToken: string;
					readonly installationId?: string | undefined;
				}) =>
					Effect.gen(function* () {
						const target =
							input.installationId === undefined
								? undefined
								: (yield* findPrivateTarget(input.userId, input.installationId)).plugin;
						const upload = yield* uploadIntents.readTemporaryUpload(
							input.uploadToken,
							input.userId,
						);
						const pluginPackage = yield* openPluginArchive(upload.locator, input.userId);
						const normalized = yield* validateCandidate(
							input.userId,
							yield* normalizePluginSource(pluginPackage.manifest, archiveSource(pluginPackage)),
							target,
						);
						yield* validateDependencies(normalized, input.userId);
						const { metadata, operations, configSchema } = normalized.manifest;
						const textKeys = new Set(
							manifestTexts(normalized.manifest).map(({ text }) => text.key),
						);
						const network = pluginNetworkAccess(normalized.manifest);
						return {
							metadata,
							configSchema,
							network: {
								origins: network.origins,
								enteredServers: contactsEnteredServers(network),
							},
							operations: operations.map(({ auth, slug, hints, title, description }) => ({
								auth,
								slug,
								hints,
								title,
								description,
							})),
							catalogs: Object.fromEntries(
								Object.entries(normalized.catalogs).map(([locale, catalog]) => [
									locale,
									Object.fromEntries(Object.entries(catalog).filter(([key]) => textKeys.has(key))),
								]),
							),
						};
					}).pipe(structureOwnedPluginFailure),
			);

			const updatePrivateUnlocked = Effect.fn("PluginInstallationService.updatePrivateUnlocked")(
				function* (input: UpdatePrivatePluginInput) {
					const { plugin, installation } = yield* findPrivateTarget(
						input.userId,
						input.installationId,
					);
					const pluginId = PluginId.make(plugin.id);
					return yield* withPrivatePluginPackage(input, input.userId, (pluginPackage) =>
						Effect.gen(function* () {
							const normalized = yield* validateCandidate(
								input.userId,
								yield* normalizePluginSource(pluginPackage.manifest, archiveSource(pluginPackage)),
								plugin,
							);
							const { manifest } = normalized;

							const updated = yield* Effect.uninterruptible(
								transaction(
									input.userId,
									Effect.gen(function* () {
										yield* repository.lockIngestionForUser(input.userId);
										yield* installations.assertIngestionActive(input.userId, installation.id);
										yield* assertPackageAvailable(manifest, pluginId);
										const current = yield* repository.findPrivateTargetForUser(
											plugin.id,
											input.userId,
										);
										const currentInstallation = yield* installations.findByUserAndPlugin(
											input.userId,
											plugin.id,
										);
										if (!current || currentInstallation?.id !== installation.id) {
											return yield* new PluginNotFoundError({
												reason: { pluginId, code: "plugin-not-found" },
											});
										}
										// A retained revision this release can't read has no declarations to compare.
										if ("manifest" in current) {
											yield* validateAdditiveSchemaEvolution(current.manifest, manifest);
										}
										const declarations =
											"manifest" in current
												? yield* repository.findReferencedRemovedDeclarations(current, manifest)
												: [];
										if (declarations.length > 0) {
											return yield* new PluginConflictError({
												reason: {
													pluginId,
													declarations,
													code: "referenced-definition-incompatible",
												},
											});
										}
										if (current.contentHash !== input.contentHash) {
											return yield* new PluginConflictError({
												reason: { pluginId, code: "source-revision-stale" },
											});
										}
										yield* validateDependencies(normalized, input.userId);
										if (
											currentInstallation.health === "incompatible" &&
											!currentInstallation.isInitialized &&
											normalized.contentHash !== current.contentHash
										) {
											return yield* new PluginValidationError({
												issues: ["Initialization recovery must use the retained package revision"],
											});
										}
										const configResult = yield* Effect.result(
											resolveConfig(manifest, currentInstallation.config, input.config),
										);
										if (
											currentInstallation.incompatibilityReason !== null &&
											Result.isFailure(configResult)
										) {
											return yield* configResult.failure;
										}
										const persistedId = yield* ingestionLock.persistUserPlugin(normalized, {
											scope: "user",
											pluginId: current.id,
											ownerId: input.userId,
										});
										if (persistedId !== current.id) {
											return yield* new PluginValidationError({
												issues: ["Plugin update did not retain its stable identity"],
											});
										}
										if (Result.isFailure(configResult)) {
											const healthReason =
												"Configuration does not match the active package revision";
											yield* installations.updateHealth({
												healthReason,
												id: currentInstallation.id,
												health: "needs-configuration",
											});
											return { id: currentInstallation.id };
										}
										yield* lockSettingsAssetReferences({
											ownerUserId: input.userId,
											properties: configResult.success,
											propertiesSchema: manifest.configSchema,
										});
										return yield* savePrivateInstallation(
											input.userId,
											current,
											currentInstallation,
											{
												config: configResult.success,
												isHidden: currentInstallation.isHidden,
												sortOrder: currentInstallation.sortOrder,
											},
										);
									}),
								),
							);
							if ("lifecycle" in updated && updated.lifecycle) {
								yield* dispatchRecoveryLifecycle(updated.lifecycle);
							}
							return {
								id: updated.id,
								pluginId: PluginId.make(plugin.id),
								contentHash: normalized.contentHash,
							};
						}),
					);
				},
			);

			const updatePrivatePlugin = Effect.fn("PluginInstallationService.updatePrivatePlugin")(
				(input: UpdatePrivatePluginInput) =>
					entitlements.require("pro").pipe(
						Effect.andThen(
							updatePrivateUnlocked(input).pipe(
								Effect.map(({ id, pluginId }) => ({ id, pluginId })),
								structureOwnedPluginFailure,
							),
						),
					),
			);

			const pushPrivatePlugin = Effect.fn("PluginInstallationService.pushPrivatePlugin")(
				(input: { readonly userId: UserId; readonly uploadToken: string }) =>
					entitlements.require("pro").pipe(
						Effect.andThen(
							Effect.gen(function* () {
								// The package ID is known only after the build, so the update fences on every
								// plugin's content hash as it was before the build started.
								const before = new Map(
									(yield* repository.listPrivateContentHashesForUser(input.userId)).map(
										(plugin) => [plugin.packageId, plugin],
									),
								);
								return yield* withPrivatePluginPackage(input, input.userId, (pluginPackage) =>
									Effect.gen(function* () {
										const { packageId } = pluginPackage.manifest.metadata;
										const claim = yield* repository.findPrivateByPackageIdForUser(
											packageId,
											input.userId,
										);
										const installation =
											claim === null || claim.status === "inactive"
												? null
												: yield* installations.findByUserAndPlugin(input.userId, claim.id);
										if (claim === null || installation === null) {
											const { id, pluginId, contentHash } = yield* installPrivateUnlocked({
												...pluginPackage,
												config: {},
												userId: input.userId,
											});
											return { id, pluginId, contentHash };
										}
										const fenced = before.get(packageId);
										if (fenced?.id !== claim.id) {
											return yield* new PluginConflictError({
												reason: {
													code: "source-revision-stale",
													pluginId: PluginId.make(claim.id),
												},
											});
										}
										return yield* updatePrivateUnlocked({
											...pluginPackage,
											userId: input.userId,
											contentHash: fenced.contentHash,
											installationId: installation.id,
										});
									}),
								);
							}).pipe(structureOwnedPluginFailure),
						),
					),
			);

			const rebuildPrivatePlugin = Effect.fn("PluginInstallationService.rebuildPrivatePlugin")(
				function* (
					target: { readonly ownerId: string; readonly installationId: string },
					release: string,
				) {
					const userId = UserId.make(target.ownerId);
					const { plugin } = yield* findOwnedInstallation(userId, target.installationId);
					if (pluginManifestCompatibility(plugin.manifest, release).code !== "compatible") {
						return;
					}
					yield* Effect.gen(function* () {
						const source = yield* repository.findActiveSource(plugin.id);
						const { pluginPackage } = yield* builder.build({
							owner: userId,
							lane: "background",
							tree: source.files,
							ryotRelease: release,
						});
						yield* updatePrivateUnlocked({
							...pluginPackage,
							source,
							userId,
							contentHash: plugin.contentHash,
							installationId: target.installationId,
						});
					}).pipe(
						Effect.catchIf(isRebuildFailure, (failure) =>
							Effect.logWarning("plugin could not be rebuilt for this release").pipe(
								Effect.annotateLogs({
									release,
									pluginId: plugin.id,
									...(failure instanceof PluginBuildFailure
										? { diagnostics: failure.diagnostics }
										: { failure }),
								}),
								Effect.andThen(
									transaction(
										userId,
										repository
											.lockIngestionForUser(userId)
											.pipe(
												Effect.andThen(
													repository.recordRebuildFailure({
														release,
														pluginId: plugin.id,
														contentHash: plugin.contentHash,
													}),
												),
											),
									),
								),
							),
						),
					);
				},
			);

			// Each plugin's failure stays with it; an unavailable builder fails the pass once, after it.
			const rebuildStalePrivatePlugins = Effect.fn(
				"PluginInstallationService.rebuildStalePrivatePlugins",
			)(function* () {
				const release = yield* ServerRelease;
				const unavailable: PluginBuildUnavailable[] = [];
				let after: null | string = null;
				let stale: Effect.Success<ReturnType<typeof repository.listStaleBuiltPrivatePlugins>>;
				do {
					stale = yield* repository.listStaleBuiltPrivatePlugins(
						release,
						after,
						REBUILD_BATCH_SIZE,
					);
					for (const target of stale) {
						const skipped = (failure: unknown) =>
							Effect.logWarning("plugin rebuild skipped", failure).pipe(
								Effect.annotateLogs({ release, pluginId: target.id }),
							);
						yield* rebuildPrivatePlugin(target, release).pipe(
							Effect.catch((error) => {
								if (error instanceof PluginBuildUnavailable) {
									unavailable.push(error);
								}
								return skipped(error);
							}),
							Effect.catchDefect(skipped),
						);
					}
					after = stale.at(-1)?.id ?? after;
				} while (stale.length === REBUILD_BATCH_SIZE);
				const [first] = unavailable;
				return yield* first ?? Effect.void;
			});

			const updateInstallationUnlocked = Effect.fn(
				"PluginInstallationService.updateInstallationUnlocked",
			)(function* (userId: UserId, installationId: string, payload: UpdatePluginInstallationBody) {
				yield* repository.lockIngestionForUser(userId);
				const { plugin, installation: state } = yield* findOwnedInstallation(
					userId,
					installationId,
				);
				const pluginId = PluginId.make(plugin.id);
				if (plugin.scope === "system" && Object.hasOwn(payload, "config")) {
					return yield* new PluginConflictError({ reason: { pluginId, code: "system-plugin" } });
				}
				const isHidden = payload.isHidden ?? state.isHidden;
				if (
					payload.isHidden === false &&
					state.health !== "ready" &&
					state.health !== "needs-configuration"
				) {
					return yield* new PluginConflictError({
						reason: { pluginId, health: state.health, code: "installation-not-ready" },
					});
				}
				const config =
					plugin.scope === "system"
						? {}
						: yield* resolveConfig(plugin.manifest, state.config, payload.config);
				if (plugin.scope === "user") {
					yield* lockSettingsAssetReferences({
						properties: config,
						ownerUserId: userId,
						propertiesSchema: plugin.manifest.configSchema,
					});
				}
				const saved = yield* Effect.uninterruptible(
					installations.updateState({
						config,
						isHidden,
						id: state.id,
						sortOrder: payload.sortOrder ?? state.sortOrder,
					}),
				);
				if (!saved) {
					return yield* new PluginNotFoundError({ reason: { pluginId, code: "plugin-not-found" } });
				}
				return { id: saved.id, pluginId: PluginId.make(plugin.id) };
			});

			const updateInstallationPrepared = Effect.fn(
				"PluginInstallationService.updateInstallationPrepared",
			)(function* (userId: UserId, installationId: string, payload: UpdatePluginInstallationBody) {
				const selected = yield* findOwnedInstallation(userId, installationId);
				const { plugin, installation } = selected;
				if (
					payload.isHidden !== false ||
					plugin.scope !== "user" ||
					installation.health !== "incompatible" ||
					installation.incompatibilityReason === null
				) {
					return yield* transaction(
						userId,
						updateInstallationUnlocked(userId, installationId, payload),
					);
				}
				const normalized = yield* validateRetainedRecovery(userId, selected);
				const config = yield* resolveConfig(
					normalized.manifest,
					installation.config,
					payload.config,
				);
				const updated = yield* Effect.uninterruptible(
					transaction(
						userId,
						Effect.gen(function* () {
							yield* repository.lockIngestionForUser(userId);
							yield* installations.assertIngestionActive(userId, installationId);
							const current = yield* findOwnedInstallation(userId, installationId);
							const pluginId = PluginId.make(plugin.id);
							yield* assertPackageAvailable(current.plugin.manifest, pluginId);
							if (
								current.plugin.id !== plugin.id ||
								current.plugin.scope !== "user" ||
								current.plugin.packageId !== plugin.packageId ||
								current.plugin.contentHash !== plugin.contentHash ||
								current.plugin.activationId !== plugin.activationId ||
								current.installation.activeConfigRevisionId !==
									installation.activeConfigRevisionId ||
								current.installation.health !== installation.health ||
								current.installation.incompatibilityReason !== installation.incompatibilityReason ||
								current.installation.isInitialized !== installation.isInitialized ||
								current.installation.isHidden !== installation.isHidden ||
								current.installation.sortOrder !== installation.sortOrder ||
								current.installation.updatedAt.getTime() !== installation.updatedAt.getTime() ||
								!(yield* repository.isActiveRevision({
									pluginId: plugin.id,
									contentHash: normalized.contentHash,
								}))
							) {
								return yield* new PluginConflictError({
									reason: { pluginId, code: "source-revision-stale" },
								});
							}
							yield* validateDependencies(normalized, userId);
							yield* lockSettingsAssetReferences({
								properties: config,
								ownerUserId: userId,
								propertiesSchema: normalized.manifest.configSchema,
							});
							const saved = yield* savePrivateInstallation(
								userId,
								current.plugin,
								current.installation,
								{
									config,
									isHidden: false,
									sortOrder: payload.sortOrder ?? current.installation.sortOrder,
								},
							);
							// The active revision's recorded release is the plugin's built release.
							yield* queueStaleBuildRebuild(jobs, [normalized.manifest.ryotRelease]);
							return saved;
						}),
					),
				);
				if (updated.lifecycle) {
					yield* dispatchRecoveryLifecycle(updated.lifecycle);
				}
				return { id: updated.id, pluginId: PluginId.make(plugin.id) };
			});
			const updateInstallation = Effect.fn("PluginInstallationService.updateInstallation")(
				(userId: UserId, installationId: string, payload: UpdatePluginInstallationBody) =>
					updateInstallationPrepared(userId, installationId, payload).pipe(
						structureOwnedPluginFailure,
					),
			);

			const assertUnreferenced = Effect.fn("PluginInstallationService.assertUnreferenced")(
				function* (
					plugin: StoredPluginIdentity,
					installation: PluginInstallationRow,
					pluginId: PluginId,
				) {
					if (
						yield* repository.hasIntegrationReferences({
							pluginId: plugin.id,
							pluginInstallationId: installation.id,
						})
					) {
						return yield* new PluginConflictError({
							reason: { pluginId, code: "integration-referenced" },
						});
					}
					if (yield* repository.hasEntityReferences(plugin.id)) {
						return yield* new PluginConflictError({
							reason: { pluginId, code: "entity-referenced" },
						});
					}
					if (yield* repository.hasDefinitionReferences(plugin.id)) {
						return yield* new PluginConflictError({
							reason: { pluginId, code: "entity-referenced" },
						});
					}
					if (
						yield* savedViewReferences.hasCustomSavedViewReferences(
							UserId.make(installation.userId),
							installation.id,
						)
					) {
						return yield* new PluginConflictError({
							reason: { pluginId, code: "saved-view-referenced" },
						});
					}
					return yield* Effect.void;
				},
			);

			const uninstallPlugin = Effect.fn("PluginInstallationService.uninstallPlugin")(
				function* (userId: UserId, installationId: string, activationId: string) {
					const removed = yield* Effect.uninterruptible(
						database.transaction(
							Effect.gen(function* () {
								yield* repository.lockIngestionForUser(userId);
								const receipt = yield* repository.findUninstalledActivation(activationId);
								yield* database.acquireUserWriteLock(userId);
								if (receipt?.ownerId === userId && receipt.installationId === installationId) {
									return {
										replayed: true,
										result: {
											id: receipt.installationId,
											pluginId: PluginId.make(receipt.pluginId),
										},
									};
								}
								const { plugin, installation } = yield* findOwnedTarget(userId, installationId);
								if (plugin.scope === "system") {
									return yield* new PluginConflictError({
										reason: { code: "system-plugin", pluginId: PluginId.make(plugin.id) },
									});
								}
								if (plugin.activationId !== activationId) {
									return yield* new PluginNotFoundError({
										reason: { code: "plugin-not-found", pluginId: PluginId.make(plugin.id) },
									});
								}
								const current = yield* repository.findPrivateTargetForUser(plugin.id, userId);
								const currentInstallation = yield* installations.findByUserAndPlugin(
									userId,
									plugin.id,
								);
								if (
									!current ||
									current.activationId !== activationId ||
									currentInstallation?.id !== installation.id
								) {
									return yield* new PluginNotFoundError({
										reason: { code: "plugin-not-found", pluginId: PluginId.make(plugin.id) },
									});
								}
								yield* assertUnreferenced(current, currentInstallation, PluginId.make(current.id));
								yield* installations.beginIngestionRetirement(userId, currentInstallation.id);
								return {
									replayed: false,
									result: { id: installation.id, pluginId: PluginId.make(plugin.id) },
								};
							}),
						),
					);
					if (!removed.replayed) {
						yield* ingestionRetirement.retire({
							userId,
							policy: { kind: "removal" },
							pluginInstallationId: removed.result.id,
						});
						yield* database.transaction(
							Effect.gen(function* () {
								yield* repository.lockIngestionForUser(userId);
								yield* database.acquireUserWriteLock(userId);
								const current = yield* repository.findPrivateTargetForUser(
									removed.result.pluginId,
									userId,
								);
								const receipt = yield* repository.findUninstalledActivation(activationId);
								if (
									receipt?.ownerId === userId &&
									receipt.installationId === removed.result.id &&
									receipt.pluginId === removed.result.pluginId
								) {
									return yield* Effect.void;
								}
								if (!current || current.activationId !== activationId) {
									return yield* new PluginNotFoundError({
										reason: { code: "plugin-not-found", pluginId: removed.result.pluginId },
									});
								}
								yield* installations.remove(removed.result.id);
								yield* repository.deactivate(current.id);
								yield* invalidator.user(userId);
								return yield* Effect.void;
							}),
						);
					}
					return removed.result;
				},
				Effect.catchTag("PluginRevisionIncompatibleError", (error) =>
					Effect.fail(incompatibleRevisionConflict(error)),
				),
			);

			const saveUserSettings = Effect.fn("PluginInstallationService.saveUserSettings")(
				(
					userId: UserId,
					installationId: string,
					values: Record<string, JsonValue>,
					reset?: boolean,
				) => userSettings.save(userId, installationId, values, reset ?? false),
			);

			return {
				uninstallPlugin,
				saveUserSettings,
				pushPrivatePlugin,
				updateInstallation,
				updatePrivatePlugin,
				inspectPrivatePlugin,
				installPrivatePlugin,
				rebuildStalePrivatePlugins,
				provisionSystemInstallations,
				reconcileSystemInstallations,
				dispatchPendingInstallationLifecycle,
				setHomeView: (...input: Parameters<typeof setHomeView>) =>
					setHomeView(...input).pipe(
						Effect.catchTag("PluginRevisionIncompatibleError", (error) =>
							Effect.fail(new PluginRequestError({ reason: error.requirement })),
						),
					),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(PluginUserSettingsWriter.layer.pipe(Layer.provide(PluginIngestionFence.layer))),
	);
	static readonly layerRuntime = Layer.effect(this, this.make).pipe(
		Layer.provide(PluginUserSettingsWriter.layer.pipe(Layer.provide(PluginIngestionFence.layer))),
	);
	static readonly layerMigration = Layer.effect(this, this.make).pipe(
		Layer.provide(PluginUserSettingsWriter.layer.pipe(Layer.provide(PluginIngestionFence.layer))),
	);
}
