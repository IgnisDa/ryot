import { DbError } from "@ryot-io/contract/errors";
import {
	PLUGIN_ACTIVATION_REVIEW_LIMITS,
	type PluginActivationSource,
} from "@ryot-io/contract/modules/plugins/authority";
import { findDependencyCycle } from "@ryot-io/contract/modules/plugins/dependencies";
import { manifestTexts, type PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { pluginManifestCompatibility } from "@ryot-io/contract/modules/plugins/manifest-upgrade";
import {
	pluginPackageKey,
	PluginPackageReference,
} from "@ryot-io/contract/modules/plugins/references";
import {
	type PluginActivationApproval,
	type PluginActivationReview,
	PluginApprovalRequired,
	PluginConflictError,
	type PluginHomeViewSelection,
	type PluginMessageCatalogs,
	PluginNotFoundError,
	PluginRequestError,
	type UpdatePluginInstallationBody,
	type UpdatePrivatePluginBody,
} from "@ryot-io/contract/modules/plugins/schemas";
import { KernelSavedViewRendererName } from "@ryot-io/contract/modules/saved-views/schemas";
import { PluginId, type PluginPackageId, UserId } from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { buildValidatedDefinitionSnapshot } from "@ryot-io/definitions/definition-set";
import { definitionSourceFromSnapshot } from "@ryot-io/definitions/snapshot";
import { mergeManifestDefinitions } from "@ryot-io/definitions/source";
import { emptyCatalogRegistry, registerCatalog } from "@ryot-io/i18n/catalog";
import { formatForModel } from "@ryot-io/i18n/format";
import { SOURCE_LOCALE } from "@ryot-io/i18n/locale";
import { KERNEL_NAMESPACE, stampNamespace } from "@ryot-io/i18n/message";
import { loadKernelCatalog } from "@ryot-io/kernel-messages/catalog";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { readPluginArchiveStream, writePluginArchive } from "@ryot-io/plugin-archive";
import { PluginBuildFailure, PluginBuildUnavailable } from "@ryot-io/plugin-build/diagnostics";
import type { PluginClientArtifact } from "@ryot-io/plugin-client-contract";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { Context, Effect, Layer, Ref, Result, Schema } from "effect";

import {
	ManagedAssetReferenceLocker,
	type OwnedManagedAssetPropertyRecord,
} from "#lib/domain/managed-asset-writes";
import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { UploadIntentsService } from "#modules/assets/uploads/intents";
import { DefinitionRepository } from "#modules/definitions/repository";
import { FoldMarks } from "#modules/derived-values/marks";
import { AccountAdmission } from "#modules/mutations/account-admission";
import { NotificationAdmissions } from "#modules/notifications/admission";
import { ServerRelease } from "#platform/build-info";
import { DatabaseSession, dieOnSessionState } from "#platform/db/session";
import { EntitlementService } from "#platform/entitlements";
import { JobQueue } from "#platform/jobs/queue";

import { PluginPendingActivationRepository } from "../activations/repository";
import { PluginActivationRetirements } from "../activations/retirements";
import { approvalCovers, needsApproval } from "../authority/approval";
import { PLUGIN_DATA_IMPACT_LIMIT, pluginDataImpact } from "../authority/data-impact";
import { authorityGrowth } from "../authority/growth";
import { pluginAuthority } from "../authority/projection";
import { PluginSourceBuilder } from "../builds/builder";
import { queueStaleBuildRebuild } from "../builds/rebuild-queue";
import { PluginCatalogInvalidator, userCatalogTransaction } from "../catalog/events";
import { PluginSavedViewReferences } from "../catalog/saved-view-references";
import { resolvePluginConfig } from "../configuration/revisions";
import { PluginDraftRepository } from "../drafts/repository";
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
import { diffSchemaEvolution, SchemaEvolutionError } from "../packages/schema-evolution";
import type {
	BuiltPluginPackage,
	NormalizedPlugin,
	PluginScriptDescriptor,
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
import { PluginPublishers } from "../publishers/service";
import { activeDependencyRevision } from "../sources/service";
import { PluginInstallationLifecycleDispatcher } from "./job";
import { PluginInstallationRepository, type PluginInstallationRow } from "./repository";

type PrivatePluginPackageInput = BuiltPluginPackage | { readonly uploadToken: string };

const KeptUploadBuild = Schema.fromJsonString(
	Schema.Struct({
		ryotRelease: Schema.String,
		dependencySources: Schema.Array(
			Schema.Struct({ ...PluginPackageReference.fields, sourceHash: Schema.String }),
		),
	}),
);
const encodeKeptUploadBuild = Schema.encodeEffect(KeptUploadBuild);
const decodeKeptUploadBuild = Schema.decodeEffect(KeptUploadBuild);

/** What submitted a candidate revision, and the review its caller approved if it can approve. */
type ActivationInitiator = ActivationRequest & { readonly source: PluginActivationSource };

type UpdatePrivatePluginInput = UpdatePrivatePluginTarget & {
	readonly initiator: ActivationInitiator;
};

/**
 * A request's caller, and whether it approves activation in the request itself: a first-party app,
 * or Ryo once the person decided its approval.
 */
type ActivationRequest = {
	readonly approver: boolean;
	readonly approved?: undefined | PluginActivationApproval;
};

/** A build of the caller's plugin's workspace, named by the draft revision it built. */
type DraftActivationTarget = {
	readonly userId: UserId;
	readonly pluginId: string;
	readonly draftRevision: number;
};

type HomeSavedViewTarget = NonNullable<
	Effect.Success<ReturnType<PluginInstallationRepository["Service"]["findHomeSavedView"]>>
>;

type PluginUpload = Pick<
	Effect.Success<ReturnType<UploadIntentsService["Service"]["claimTemporaryUpload"]>>,
	"locator" | "derivative"
>;

/** A revision a person reviews: what it declares, runs and imports, and its messages. */
type ReviewedRevision = ActivationCandidate &
	Pick<NormalizedPlugin, "catalogs"> & { readonly scripts: ReadonlyArray<PluginScriptDescriptor> };

/** What activating a revision depends on beyond its own plugin. */
type ActivationCandidate = Pick<NormalizedPlugin, "manifest"> & {
	readonly compiledClient?: undefined | Pick<PluginClientArtifact, "imports">;
};

type InstallPrivatePluginInput = ActivationRequest &
	PrivatePluginPackageInput & { readonly userId: UserId; readonly config: Record<string, unknown> };

/** A person's decision in Ryot on a pending activation, as reviewed at `reviewRevision`. */
type PendingActivationDecision = {
	readonly userId: UserId;
	readonly firstParty: boolean;
	readonly reviewRevision: number;
	readonly pendingActivationId: string;
};

type DecodedInstallPrivatePluginInput = BuiltPluginPackage & {
	readonly userId: UserId;
	readonly initiator: ActivationInitiator;
	readonly config: Record<string, unknown>;
};

type UpdatePrivatePluginTarget = PrivatePluginPackageInput &
	Omit<UpdatePrivatePluginBody, "approved" | "uploadToken"> & {
		readonly userId: UserId;
		readonly installationId: string;
	};

/**
 * A staged revision activating as a person approved it. `fence` re-checks, under the activation's
 * locks, that it is still the activation they reviewed, and `stale` records a recounted data impact
 * their approval no longer covers.
 */
type ReviewedActivation = {
	readonly userId: UserId;
	readonly baseRevisionId: null | string;
	readonly approvedImpact: PluginActivationReview["impact"];
	readonly config: undefined | Readonly<Record<string, unknown>>;
	readonly staged: { readonly pluginId: string; readonly pluginRevisionId: string };
	readonly fence: Effect.Effect<void, DbError | PluginConflictError | PluginNotFoundError>;
	readonly stale: (
		recounted: Pick<PluginActivationReview, "impact" | "baseCatalogs">,
	) => Effect.Effect<void, DbError>;
};

const requireApprovalInRyot = (input: { readonly firstParty: boolean }) =>
	input.firstParty
		? Effect.void
		: Effect.fail(new PluginApprovalRequired({ reason: { code: "approval-in-ryot-required" } }));

const unattendedPush: ActivationInitiator = { source: "push", approver: false };

const staleReview = () => new PluginConflictError({ reason: { code: "activation-review-stale" } });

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
	if (target.view.renderer.kind === "kernel") {
		return Schema.is(KernelSavedViewRendererName)(target.view.renderer.name);
	}
	return (
		pluginsById.get(target.view.renderer.pluginId)?.manifest.client?.exports?.[
			target.view.renderer.exportName
		]?.kind === "page"
	);
};

const catalogsLimitedTo = (
	catalogs: PluginMessageCatalogs,
	keys: ReadonlySet<string>,
): PluginMessageCatalogs =>
	Object.fromEntries(
		Object.entries(catalogs).map(([locale, catalog]) => [
			locale,
			Object.fromEntries(Object.entries(catalog).filter(([key]) => keys.has(key))),
		]),
	);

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

// Failure structuring knows only plugin failures, so an approval refusal is held out of it.
const holdApprovalRefusal = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
	effect.pipe(
		Effect.map((value) => ({ value, refused: false as const })),
		Effect.catchIf(
			(error): error is Extract<E, PluginApprovalRequired> =>
				error instanceof PluginApprovalRequired,
			(refusal) => Effect.succeed({ refusal, refused: true as const }),
		),
	);

const releaseApprovalRefusal = <A, E, R>(
	effect: Effect.Effect<
		| { readonly value: A; readonly refused: false }
		| { readonly refused: true; readonly refusal: PluginApprovalRequired },
		E,
		R
	>,
) =>
	Effect.flatMap(effect, (result) =>
		result.refused ? Effect.fail(result.refusal) : Effect.succeed(result.value),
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
			const pendingActivations = yield* PluginPendingActivationRepository;
			const workspaces = yield* PluginDraftRepository;
			const retirements = yield* PluginActivationRetirements;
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
			const publishers = yield* PluginPublishers;
			const jobs = yield* JobQueue;
			const notifications = yield* NotificationAdmissions;
			const folds = yield* FoldMarks;
			const kernelSourceCatalog = yield* loadKernelCatalog(SOURCE_LOCALE);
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
				function* (plugin: ActivationCandidate, userId: UserId) {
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
					const root = { scope: "user" as const, packageId: plugin.manifest.metadata.packageId };
					const declared = new Map<string, PluginManifest["dependencies"]>();
					for (const [scope, plugins] of [
						["system", system],
						["user", privatePlugins],
					] as const) {
						for (const { manifest, packageId } of plugins) {
							declared.set(pluginPackageKey({ scope, packageId }), manifest.dependencies);
						}
					}
					declared.set(pluginPackageKey(root), plugin.manifest.dependencies);
					const cycle = findDependencyCycle(root, (key) =>
						declared.has(key) ? (declared.get(key) ?? {}) : null,
					);
					if (cycle) {
						return yield* new PluginValidationError({
							issues: [
								`Dependencies form a cycle: ${cycle.map(({ scope, packageId }) => `${scope}/${packageId}`).join(" -> ")}`,
							],
						});
					}
					return yield* Effect.void;
				},
			);

			const keptUploadBuild = Effect.fn("PluginInstallationService.keptUploadBuild")(function* (
				userId: UserId,
				derivative: PluginUpload["derivative"],
				release: string,
			) {
				if (derivative === null) {
					return undefined;
				}
				const kept = yield* decodeKeptUploadBuild(derivative.key);
				if (kept.ryotRelease !== release) {
					return undefined;
				}
				for (const dependency of kept.dependencySources) {
					const current = yield* activeDependencyRevision(repository, userId, dependency);
					if (current?.sourceHash !== dependency.sourceHash) {
						return undefined;
					}
				}
				const archive = yield* readPluginArchiveStream(
					yield* objectStorage.openObject(derivative.locator),
					release,
				);
				if (archive.cache === undefined) {
					return undefined;
				}
				const built: BuiltPluginPackage = {
					...archive.cache,
					source: { files: archive.source, hash: archive.sourceHash },
				};
				return built;
			});

			// An upload's own cache is never trusted: only the server writes a kept build.
			const buildUpload = Effect.fn("PluginInstallationService.buildUpload")(function* (
				userId: UserId,
				upload: PluginUpload,
			) {
				const release = yield* ServerRelease;
				const kept = yield* keptUploadBuild(userId, upload.derivative, release).pipe(
					Effect.catch((error) =>
						Effect.logWarning("kept plugin upload build is unreadable").pipe(
							Effect.annotateLogs({ error: String(error) }),
							Effect.as(undefined),
						),
					),
				);
				if (kept !== undefined) {
					return { built: kept, fresh: undefined };
				}
				const archive = yield* readPluginArchiveStream(
					yield* objectStorage.openObject(upload.locator),
					release,
					{ ignoreCache: true },
				);
				const source: PluginSourceFiles = { files: archive.source, hash: archive.sourceHash };
				const { pluginPackage, dependencySources } = yield* builder.build({
					owner: userId,
					tree: source.files,
					lane: "interactive",
					ryotRelease: release,
				});
				const built: BuiltPluginPackage = { ...pluginPackage, source };
				return { built, fresh: { release, dependencySources } };
			});

			const keepUploadBuild = Effect.fn("PluginInstallationService.keepUploadBuild")(function* (
				userId: UserId,
				uploadToken: string,
				{ built, fresh }: Effect.Success<ReturnType<typeof buildUpload>>,
			) {
				if (fresh === undefined) {
					return;
				}
				const { source, ...cache } = built;
				yield* Effect.gen(function* () {
					const key = yield* encodeKeptUploadBuild({
						ryotRelease: fresh.release,
						dependencySources: fresh.dependencySources,
					});
					const bytes = yield* Effect.try({
						catch: String,
						try: () =>
							writePluginArchive({ cache, source: source.files, ryotRelease: fresh.release }),
					});
					yield* uploadIntents.storeTemporaryDerivative(uploadToken, userId, key, bytes);
				}).pipe(
					Effect.catch((error) =>
						Effect.logWarning("plugin upload build could not be kept").pipe(
							Effect.annotateLogs({ error: String(error) }),
						),
					),
				);
			});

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
							buildUpload(userId, claimed).pipe(
								Effect.flatMap(({ built }) => consume(built)),
								Effect.ensuring(
									uploadIntents.deleteTemporaryUpload(claimed.intentId).pipe(Effect.ignore),
								),
							),
						),
					);
			};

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
			const dispatchLifecycle = Effect.fn("PluginInstallationService.dispatchLifecycle")(
				(
					input: NonNullable<
						Effect.Success<ReturnType<typeof savePrivateInstallation>>["lifecycle"]
					>,
				) =>
					lifecycleDispatcher
						.dispatch(input)
						.pipe(
							Effect.catchCause((cause) =>
								Effect.logError("plugin installation lifecycle dispatch failed", cause).pipe(
									Effect.annotateLogs({ installationId: input.installationId }),
								),
							),
						),
			);
			/**
			 * Checks that the owner's installation can take a revision and resolves the configuration it
			 * would run with: a first installation's must be valid, while an existing installation whose
			 * stored configuration no longer fits needs configuration.
			 */
			const prepareActivation = Effect.fn("PluginInstallationService.prepareActivation")(
				function* (input: {
					readonly contentHash: string;
					readonly manifest: PluginManifest;
					readonly installation: null | PluginInstallationRow;
					readonly config: undefined | Readonly<Record<string, unknown>>;
				}) {
					const { installation } = input;
					if (installation === null) {
						return {
							installation,
							config: yield* resolvePluginConfig(input.manifest.configSchema, {}, input.config),
						};
					}
					if (
						installation.health === "incompatible" &&
						!installation.isInitialized &&
						!(yield* repository.isActiveRevision({
							contentHash: input.contentHash,
							pluginId: installation.pluginId,
						}))
					) {
						return yield* new PluginValidationError({
							issues: ["Initialization recovery must use the retained package revision"],
						});
					}
					const config = yield* Effect.result(
						resolvePluginConfig(input.manifest.configSchema, installation.config, input.config),
					);
					if (installation.incompatibilityReason !== null && Result.isFailure(config)) {
						return yield* config.failure;
					}
					return { config, installation };
				},
			);
			/**
			 * Makes a stored revision its plugin's active one and brings the owner's installation to it,
			 * creating a first installation. It runs inside the owner's ingestion transaction.
			 */
			const activateStaged = Effect.fn("PluginInstallationService.activateStaged")(
				function* (input: {
					readonly userId: UserId;
					readonly manifest: PluginManifest;
					readonly prepared: Effect.Success<ReturnType<typeof prepareActivation>>;
					readonly staged: { readonly pluginId: string; readonly pluginRevisionId: string };
				}) {
					const { userId, staged, prepared } = input;
					yield* ingestionLock.activateUserPlugin(userId, staged);
					yield* workspaces.adoptActivatedBuild({
						pluginId: staged.pluginId,
						revisionId: staged.pluginRevisionId,
					});
					yield* pendingActivations.deleteForPlugin(staged.pluginId);
					const plugin = yield* repository.findPrivateTargetForUser(staged.pluginId, userId);
					if (!plugin) {
						return yield* new DbError({ message: "Activated plugin is not active" });
					}
					const propertiesSchema = input.manifest.configSchema;
					if (prepared.installation === null) {
						yield* lockSettingsAssetReferences({
							propertiesSchema,
							ownerUserId: userId,
							properties: prepared.config,
						});
						const systemPlugins = yield* repository.listActiveSystemPlugins();
						const current = yield* installations.listForUser(userId);
						const state = yield* installations.upsertState({
							userId,
							isHidden: false,
							health: "installing",
							config: prepared.config,
							pluginId: staged.pluginId,
							sortOrder:
								Math.max(systemPlugins.length - 1, ...current.map(({ sortOrder }) => sortOrder)) +
								1,
						});
						if (!state) {
							return yield* new DbError({ message: "Plugin installation upsert returned no row" });
						}
						const lifecycle = { installationId: state.id, activationId: plugin.activationId };
						return { lifecycle, id: state.id, activationId: plugin.activationId };
					}
					const { config, installation } = prepared;
					if (Result.isFailure(config)) {
						yield* installations.updateHealth({
							id: installation.id,
							health: "needs-configuration",
							healthReason: "Configuration does not match the active package revision",
						});
						return { lifecycle: null, id: installation.id, activationId: plugin.activationId };
					}
					yield* lockSettingsAssetReferences({
						propertiesSchema,
						ownerUserId: userId,
						properties: config.success,
					});
					const saved = yield* savePrivateInstallation(userId, plugin, installation, {
						config: config.success,
						isHidden: installation.isHidden,
						sortOrder: installation.sortOrder,
					});
					return { ...saved, activationId: saved.lifecycle?.activationId ?? plugin.activationId };
				},
			);
			/** Checks a candidate's definitions together with the owner's other plugins and the system's. */
			const validateEffectiveDefinitions = Effect.fn(
				"PluginInstallationService.validateEffectiveDefinitions",
			)(function* (userId: UserId, manifest: PluginManifest, pluginId: string | undefined) {
				yield* buildEffectiveDefinitions(
					yield* definitions.getGlobalSnapshot,
					(yield* repository.listPrivateForUser(userId)).filter(
						(candidate) => candidate.id !== pluginId,
					),
					{ manifest, id: pluginId ?? "private-plugin-candidate" },
					yield* repository.listActiveSystemPlugins(),
				);
			});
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
				yield* validateEffectiveDefinitions(userId, manifest, target?.id);
				yield* validatePluginManifestReferences(manifest);
				if (target !== undefined && "manifest" in target) {
					const { refused } = diffSchemaEvolution(target.manifest, manifest);
					if (refused.length > 0) {
						return yield* new SchemaEvolutionError({ issues: refused });
					}
				}
				const normalized = normalizePluginPackage(source);
				yield* validatePluginExecutableScripts(normalized);
				return normalized;
			});
			const reviewDataImpact = Effect.fn("PluginInstallationService.reviewDataImpact")(function* (
				target: StoredPlugin,
				next: PluginManifest,
			) {
				const result = yield* repository.countDataImpact(
					target.id,
					diffSchemaEvolution(target.manifest, next).impacts,
					{ next, base: target.manifest },
					PLUGIN_DATA_IMPACT_LIMIT,
				);
				if (result.shared) {
					return yield* new PluginRequestError({ reason: { code: "data-used-by-other-plugins" } });
				}
				const { counted } = result;
				if (
					counted.some(
						({ count, impact }) =>
							count > 0 &&
							(impact.kind === "linked-events-removed" ||
								(impact.kind !== "settings-dropped" && impact.target.type === "event")),
					)
				) {
					return yield* new PluginRequestError({ reason: { code: "recorded-history-at-risk" } });
				}
				if (
					counted.length > PLUGIN_ACTIVATION_REVIEW_LIMITS.impact ||
					counted.reduce((total, { count }) => total + count, 0) > PLUGIN_DATA_IMPACT_LIMIT
				) {
					return yield* new PluginRequestError({ reason: { code: "data-impact-too-large" } });
				}
				const { impact, baseTextKeys } = yield* pluginDataImpact(target.manifest, next, counted);
				return {
					impact,
					baseCatalogs:
						baseTextKeys.length === 0
							? {}
							: catalogsLimitedTo(
									yield* repository.findActiveCatalogs(target.id),
									new Set(baseTextKeys),
								),
				};
			});
			const candidateAuthorityGrowth = Effect.fn(function* (
				normalized: ReviewedRevision,
				base: undefined | StoredPlugin,
			) {
				return authorityGrowth(
					base === undefined
						? null
						: pluginAuthority(
								base.manifest,
								base.scripts,
								yield* repository.findActiveClientImports(base.id),
							),
					pluginAuthority(
						normalized.manifest,
						normalized.scripts,
						normalized.compiledClient?.imports ?? [],
					),
				);
			});
			const reviewCandidate = Effect.fn("PluginInstallationService.reviewCandidate")(function* (
				normalized: ReviewedRevision,
				target?: StoredPlugin | UnreadablePrivatePlugin,
			) {
				const base = target === undefined || "unreadable" in target ? undefined : target;
				const textKeys = new Set(manifestTexts(normalized.manifest).map(({ text }) => text.key));
				const review: PluginActivationReview = {
					...(base === undefined
						? { impact: [], baseCatalogs: {} }
						: yield* reviewDataImpact(base, normalized.manifest)),
					metadata: normalized.manifest.metadata,
					catalogs: catalogsLimitedTo(normalized.catalogs, textKeys),
					changes: yield* candidateAuthorityGrowth(normalized, base),
					...(base === undefined ? {} : { activeVersion: base.manifest.metadata.version }),
				};
				if (review.changes.length > PLUGIN_ACTIVATION_REVIEW_LIMITS.changes) {
					return yield* new PluginRequestError({ reason: { code: "activation-review-too-large" } });
				}
				return review;
			});
			// The plugin's name renders now: its catalogs stay inactive until the activation is approved.
			const pendingActivationMessage = (pluginId: string, plugin: ReviewedRevision) => {
				const kernel = registerCatalog(
					emptyCatalogRegistry,
					KERNEL_NAMESPACE,
					SOURCE_LOCALE,
					kernelSourceCatalog,
				);
				const catalog = plugin.catalogs[SOURCE_LOCALE];
				return kernelMessage("notification.plugin-activation-pending", {
					plugin: formatForModel(
						catalog === undefined
							? kernel
							: registerCatalog(kernel, pluginId, SOURCE_LOCALE, catalog),
						stampNamespace(pluginId, plugin.manifest.metadata.name),
					),
				});
			};
			/**
			 * Makes a stored revision its plugin's pending activation, superseding any earlier one, and
			 * notifies the owner when the plugin had none.
			 */
			const stagePendingActivation = Effect.fn("PluginInstallationService.stagePendingActivation")(
				function* (input: {
					readonly userId: UserId;
					readonly pluginId: string;
					readonly revisionId: string;
					readonly revision: ReviewedRevision;
					readonly baseRevisionId: null | string;
					readonly source: PluginActivationSource;
					readonly review: PluginActivationReview;
				}) {
					const { userId } = input;
					const pending = yield* pendingActivations.upsert({
						ownerUserId: userId,
						review: input.review,
						source: input.source,
						pluginId: input.pluginId,
						revisionId: input.revisionId,
						baseRevisionId: input.baseRevisionId,
					});
					// A superseding candidate updates the row silently: its notice was admitted when it was created.
					if (pending.reviewRevision === 0) {
						yield* notifications
							.admitWithin({
								userId,
								sourceRunId: null,
								accountUserId: userId,
								sourceSubmittedAt: null,
								sourceKey: `plugin-activation:${pending.id}`,
								request: {
									kind: "message",
									message: pendingActivationMessage(input.pluginId, input.revision),
								},
							})
							.pipe(
								Effect.catchTags({
									NotificationAdmissionConflictError: (error) =>
										new DbError({
											message: `Pending activation notice refused: ${error.reason.code}`,
										}),
									NotificationAdmissionUnavailableError: (error) =>
										new DbError({
											message: `Pending activation notice refused: ${error.reason.code}`,
										}),
								}),
							);
					}
				},
			);
			/**
			 * Stores a candidate revision under the owner's ingestion lock, as the plugin's built draft
			 * unless it is a rebuild, then activates it when it needs no approval or its caller approved its
			 * review. An approved revision that rewrites stored rows is left `retiring`, for
			 * `settleActivation` once this transaction commits. Otherwise it waits as the plugin's pending
			 * activation, superseding any earlier one.
			 */
			const activateOrStage = Effect.fn("PluginInstallationService.activateOrStage")(
				function* (input: {
					readonly userId: UserId;
					readonly normalized: NormalizedPlugin;
					readonly initiator: ActivationInitiator;
					readonly installation: null | PluginInstallationRow;
					readonly target?: StoredPlugin | UnreadablePrivatePlugin;
					readonly config: undefined | Readonly<Record<string, unknown>>;
				}) {
					const { userId, target, initiator, normalized } = input;
					const prepared = yield* prepareActivation({
						config: input.config,
						manifest: normalized.manifest,
						installation: input.installation,
						contentHash: normalized.contentHash,
					});
					const review = yield* reviewCandidate(normalized, target);
					const approved =
						!needsApproval(review) ||
						(initiator.approver &&
							initiator.approved !== undefined &&
							approvalCovers(initiator.approved, review));
					if (!approved && initiator.approver) {
						return yield* staleReview();
					}
					// Pending activations never hold configuration, which may carry secrets.
					if (!approved && input.config !== undefined) {
						return yield* new PluginApprovalRequired({
							reason: { code: "approval-in-ryot-required" },
						});
					}
					const staged = yield* ingestionLock.stageUserPlugin(
						normalized,
						target === undefined
							? { scope: "user", ownerId: userId }
							: { scope: "user", ownerId: userId, pluginId: target.id },
					);
					if (target !== undefined && staged.pluginId !== target.id) {
						return yield* new PluginValidationError({
							issues: ["Plugin update did not retain its stable identity"],
						});
					}
					if (initiator.source !== "rebuild") {
						yield* workspaces.replaceBuilt({
							origin: "user",
							ownerUserId: userId,
							pluginId: staged.pluginId,
							tree: normalized.source.files,
							revisionId: staged.pluginRevisionId,
						});
					}
					if (approved && review.impact.length > 0 && target !== undefined) {
						const baseRevisionId = yield* repository.findActiveRevisionId(target.id);
						const reviewed: ReviewedActivation = {
							userId,
							staged,
							baseRevisionId,
							config: input.config,
							stale: () => Effect.void,
							approvedImpact: initiator.approved?.impact ?? [],
							fence: Effect.flatMap(repository.findActiveRevisionId(target.id), (active) =>
								active === baseRevisionId ? Effect.void : Effect.fail(staleReview()),
							),
						};
						return { reviewed, pluginId: staged.pluginId, status: "retiring" as const };
					}
					if (approved) {
						const activated = yield* activateStaged({
							userId,
							staged,
							prepared,
							manifest: normalized.manifest,
						});
						return { ...activated, status: "active" as const, pluginId: staged.pluginId };
					}
					yield* stagePendingActivation({
						review,
						userId,
						revision: normalized,
						source: initiator.source,
						pluginId: staged.pluginId,
						revisionId: staged.pluginRevisionId,
						baseRevisionId:
							target === undefined ? null : yield* repository.findActiveRevisionId(target.id),
					});
					return { pluginId: staged.pluginId, status: "pending" as const };
				},
			);
			const assertRemovedDeclarationsUnreferenced = Effect.fn(
				"PluginInstallationService.assertRemovedDeclarationsUnreferenced",
			)(function* (current: StoredPlugin | UnreadablePrivatePlugin, next: PluginManifest) {
				if (!("manifest" in current)) {
					return yield* Effect.void;
				}
				const declarations = yield* repository.findReferencedRemovedDeclarations(current, next);
				if (declarations.length > 0) {
					return yield* new PluginConflictError({
						reason: {
							declarations,
							pluginId: PluginId.make(current.id),
							code: "referenced-definition-incompatible",
						},
					});
				}
				return yield* Effect.void;
			});
			/** An uninstalled plugin's last revision, which reinstalling it is reviewed as an update of. */
			const findReinstallTarget = Effect.fn("PluginInstallationService.findReinstallTarget")(
				function* (userId: UserId, packageId: PluginPackageId) {
					const claim = yield* repository.findPrivateByPackageIdForUser(packageId, userId);
					return claim?.status === "inactive"
						? ((yield* repository.findPrivateTargetForUser(claim.id, userId, "inactive")) ??
								undefined)
						: undefined;
				},
			);
			/** Refuses a candidate whose schema changes no activation can apply over `current`. */
			const assertEvolvable = Effect.fn("PluginInstallationService.assertEvolvable")(function* (
				current: StoredPlugin | UnreadablePrivatePlugin,
				next: PluginManifest,
			) {
				// A retained revision this release can't read has no declarations to compare.
				if ("manifest" in current) {
					const { refused } = diffSchemaEvolution(current.manifest, next);
					if (refused.length > 0) {
						return yield* new SchemaEvolutionError({ issues: refused });
					}
				}
				return yield* assertRemovedDeclarationsUnreferenced(current, next);
			});
			// A reviewed revision passed the checks against its own plugin when it was staged, and the
			// active revision is fenced; reservations and references by other plugins may have changed since.
			const lockApprovalTarget = Effect.fn("PluginInstallationService.lockApprovalTarget")(
				function* (
					userId: UserId,
					pending: { readonly pluginId: string; readonly baseRevisionId: null | string },
					manifest: PluginManifest,
				) {
					const pluginId = PluginId.make(pending.pluginId);
					if (pending.baseRevisionId === null) {
						yield* assertPackageAvailable(manifest);
						return { current: null, installation: null };
					}
					const current = yield* repository.findPrivateTargetForUser(pluginId, userId);
					const reinstalled = current
						? null
						: yield* repository.findPrivateTargetForUser(pluginId, userId, "inactive");
					if (reinstalled) {
						yield* assertPackageAvailable(manifest, pluginId);
						yield* assertRemovedDeclarationsUnreferenced(reinstalled, manifest);
						return { installation: null, current: reinstalled };
					}
					const installation = yield* installations.findByUserAndPlugin(userId, pluginId);
					if (!current || !installation) {
						return yield* new PluginNotFoundError({
							reason: { pluginId, code: "plugin-not-found" },
						});
					}
					yield* installations.assertIngestionActive(userId, installation.id);
					yield* assertPackageAvailable(manifest, pluginId);
					yield* assertRemovedDeclarationsUnreferenced(current, manifest);
					return { current, installation };
				},
			);
			/**
			 * Re-checks a reviewed activation against the owner's other plugins inside a transaction holding
			 * the owner's ingestion lock, as staging did, and recounts its data impact against the approved one.
			 */
			const checkReviewed = Effect.fn("PluginInstallationService.checkReviewed")(function* (
				input: ReviewedActivation,
			) {
				const { userId, staged } = input;
				yield* input.fence;
				const revision = yield* repository.findRevision(staged.pluginRevisionId);
				const { manifest } = revision;
				const compatibility = pluginManifestCompatibility(manifest, yield* ServerRelease);
				if (compatibility.code !== "compatible") {
					return yield* new PluginRequestError({ reason: compatibility });
				}
				const { current, installation } = yield* lockApprovalTarget(
					userId,
					{ pluginId: staged.pluginId, baseRevisionId: input.baseRevisionId },
					manifest,
				);
				yield* validateEffectiveDefinitions(userId, manifest, staged.pluginId);
				yield* validateDependencies(
					{ manifest, compiledClient: { imports: revision.imports } },
					userId,
				);
				const prepared = yield* prepareActivation({
					manifest,
					installation,
					config: input.config,
					contentHash: revision.contentHash,
				});
				const recounted =
					current !== null && "manifest" in current
						? yield* reviewDataImpact(current, manifest)
						: { impact: [], baseCatalogs: {} };
				return {
					manifest,
					prepared,
					recounted,
					covered: approvalCovers(
						{ changes: [], impact: input.approvedImpact },
						{ changes: [], impact: recounted.impact },
					),
				};
			});
			/**
			 * Activates a reviewed revision. One that still rewrites stored rows commits their retirements
			 * with it through `ChangeSets`; growth beyond the approved impact refuses the activation as
			 * stale once `stale` recorded it.
			 */
			const activateReviewed = Effect.fn("PluginInstallationService.activateReviewed")(function* (
				input: ReviewedActivation,
			) {
				const { userId, staged } = input;
				if (input.approvedImpact.length > 0 && input.baseRevisionId !== null) {
					const base = yield* repository.findRevision(input.baseRevisionId);
					const { manifest } = yield* repository.findRevision(staged.pluginRevisionId);
					const checked = yield* Ref.make<null | Effect.Success<ReturnType<typeof checkReviewed>>>(
						null,
					);
					const activated = yield* Ref.make<null | Effect.Success<
						ReturnType<typeof activateStaged>
					>>(null);
					yield* Effect.uninterruptible(
						retirements.commit({
							userId,
							manifest,
							base: base.manifest,
							pluginId: PluginId.make(staged.pluginId),
							impacts: diffSchemaEvolution(base.manifest, manifest).impacts,
							lock: repository
								.lockIngestionForUser(userId)
								.pipe(Effect.andThen(installations.lockActivation(userId, staged.pluginId))),
							check: dieOnSessionState(
								Effect.gen(function* () {
									const result = yield* checkReviewed(input);
									if (!result.covered) {
										yield* input.stale(result.recounted);
										yield* invalidator.user(userId);
										return yield* staleReview();
									}
									yield* Ref.set(checked, result);
									return result.recounted.impact.length > 0;
								}),
							),
							written: dieOnSessionState(
								Effect.gen(function* () {
									const result = yield* Ref.get(checked);
									if (result === null) {
										return yield* new DbError({
											message: "Retired data activated no checked revision",
										});
									}
									yield* Ref.set(
										activated,
										yield* activateStaged({
											userId,
											staged,
											manifest: result.manifest,
											prepared: result.prepared,
										}),
									);
									yield* invalidator.user(userId);
									return yield* Effect.void;
								}),
							),
						}),
					);
					const retired = yield* Ref.get(activated);
					if (retired !== null) {
						return retired;
					}
				}
				const outcome = yield* Effect.uninterruptible(
					transaction(
						userId,
						Effect.gen(function* () {
							yield* repository.lockIngestionForUser(userId);
							const result = yield* checkReviewed(input);
							if (!result.covered) {
								yield* input.stale(result.recounted);
								return { stale: true as const };
							}
							// Rows to rewrite appeared after the retirements found none.
							if (result.recounted.impact.length > 0) {
								return { stale: true as const };
							}
							return {
								stale: false as const,
								activated: yield* activateStaged({
									userId,
									staged,
									manifest: result.manifest,
									prepared: result.prepared,
								}),
							};
						}),
					),
				);
				if (outcome.stale) {
					return yield* staleReview();
				}
				return outcome.activated;
			});
			/** Finishes an activation its staging transaction left to rewrite stored rows. */
			const settleActivation = Effect.fn("PluginInstallationService.settleActivation")(function* (
				staged: Effect.Success<ReturnType<typeof activateOrStage>>,
			) {
				if (staged.status !== "retiring") {
					return staged;
				}
				const activated = yield* activateReviewed(staged.reviewed);
				return { ...activated, status: "active" as const, pluginId: staged.pluginId };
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

			const installPrivateUnlocked = Effect.fn("PluginInstallationService.installPrivateUnlocked")(
				function* (input: DecodedInstallPrivatePluginInput) {
					const normalized = yield* validateCandidate(
						input.userId,
						yield* normalizePluginSource(input.manifest, archiveSource(input)),
					);
					const { manifest } = normalized;
					const packageId = manifest.metadata.packageId;
					const installed = yield* Effect.uninterruptible(
						transaction(
							input.userId,
							Effect.gen(function* () {
								yield* repository.lockIngestionForUser(input.userId);
								yield* assertPackageAvailable(manifest);
								if (input.initiator.source === "push") {
									yield* publishers.adopt(input.userId, packageId);
								}
								const currentClaim = yield* repository.findPrivateByPackageIdForUser(
									packageId,
									input.userId,
								);
								if (currentClaim && currentClaim.status !== "inactive") {
									return yield* new PluginConflictError({
										reason: { packageId, code: "already-installed" },
									});
								}
								const retained = yield* findReinstallTarget(input.userId, packageId);
								if (retained) {
									yield* assertEvolvable(retained, manifest);
								}
								yield* validateEffectiveDefinitions(input.userId, manifest, retained?.id);
								yield* validateDependencies(normalized, input.userId);
								return yield* activateOrStage({
									normalized,
									...(retained === undefined ? {} : { target: retained }),
									installation: null,
									userId: input.userId,
									initiator: input.initiator,
									config: Object.keys(input.config).length > 0 ? input.config : undefined,
								});
							}),
						),
					).pipe(Effect.flatMap(settleActivation));
					const { contentHash } = normalized;
					const pluginId = PluginId.make(installed.pluginId);
					if (installed.status === "pending") {
						return { pluginId, contentHash, status: installed.status };
					}
					if (installed.lifecycle) {
						yield* dispatchLifecycle(installed.lifecycle);
					}
					return {
						pluginId,
						contentHash,
						id: installed.id,
						status: installed.status,
						activationId: installed.activationId,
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
									initiator: {
										source: "install",
										approved: input.approved,
										approver: input.approver,
									},
								}),
							).pipe(
								Effect.map((installed) =>
									installed.status === "pending"
										? { status: installed.status, pluginId: installed.pluginId }
										: {
												id: installed.id,
												status: installed.status,
												pluginId: installed.pluginId,
												activationId: installed.activationId,
											},
								),
								// Only an existing installation can disappear while it is saved.
								Effect.catchTag("PluginNotFoundError", Effect.die),
								holdApprovalRefusal,
								structurePluginFailure,
								releaseApprovalRefusal,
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
						const installed =
							input.installationId === undefined
								? undefined
								: (yield* findPrivateTarget(input.userId, input.installationId)).plugin;
						const upload = yield* uploadIntents.readTemporaryUpload(
							input.uploadToken,
							input.userId,
						);
						const build = yield* buildUpload(input.userId, upload);
						yield* keepUploadBuild(input.userId, input.uploadToken, build);
						const pluginPackage = build.built;
						const target =
							installed ??
							(yield* findReinstallTarget(input.userId, pluginPackage.manifest.metadata.packageId));
						const normalized = yield* validateCandidate(
							input.userId,
							yield* normalizePluginSource(pluginPackage.manifest, archiveSource(pluginPackage)),
							target,
						);
						yield* validateDependencies(normalized, input.userId);
						return {
							configSchema: normalized.manifest.configSchema,
							review: yield* reviewCandidate(normalized, target),
						};
					}).pipe(structureOwnedPluginFailure),
			);

			/**
			 * Checks a workspace's build of the caller's plugin as installing or updating that plugin checks
			 * it, against its active revision when it has one, with the authority it adds over that revision.
			 */
			const validateDraft = Effect.fn("PluginInstallationService.validateDraft")(
				(input: {
					readonly userId: UserId;
					readonly pluginId: string;
					readonly packageId: PluginPackageId;
					readonly pluginPackage: BuiltPluginPackage;
				}) =>
					Effect.gen(function* () {
						const source = yield* normalizePluginSource(
							input.pluginPackage.manifest,
							archiveSource(input.pluginPackage),
						);
						const { packageId } = source.manifest.metadata;
						if (packageId !== input.packageId) {
							return yield* new PluginRequestError({
								reason: {
									packageId,
									code: "package-id-mismatch",
									expectedPackageId: input.packageId,
									pluginId: PluginId.make(input.pluginId),
								},
							});
						}
						const target = yield* repository.findPrivateTargetForUser(input.pluginId, input.userId);
						const normalized = yield* validateCandidate(input.userId, source, target ?? undefined);
						yield* validateDependencies(normalized, input.userId);
						return {
							normalized,
							changes: yield* candidateAuthorityGrowth(
								normalized,
								target === null || "unreadable" in target ? undefined : target,
							),
						};
					}).pipe(structurePluginFailure),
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
										if (input.initiator.source === "push") {
											yield* publishers.adopt(input.userId, manifest.metadata.packageId);
										}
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
										yield* assertEvolvable(current, manifest);
										if (current.contentHash !== input.contentHash) {
											return yield* new PluginConflictError({
												reason: { pluginId, code: "source-revision-stale" },
											});
										}
										yield* validateEffectiveDefinitions(input.userId, manifest, current.id);
										yield* validateDependencies(normalized, input.userId);
										return yield* activateOrStage({
											normalized,
											target: current,
											config: input.config,
											userId: input.userId,
											initiator: input.initiator,
											installation: currentInstallation,
										});
									}),
								),
							).pipe(Effect.flatMap(settleActivation));
							const { contentHash } = normalized;
							if (updated.status === "pending") {
								return { pluginId, contentHash, status: updated.status };
							}
							if (updated.lifecycle) {
								yield* dispatchLifecycle(updated.lifecycle);
							}
							return { pluginId, contentHash, id: updated.id, status: updated.status };
						}),
					);
				},
			);

			const updatePrivatePlugin = Effect.fn("PluginInstallationService.updatePrivatePlugin")(
				(input: ActivationRequest & UpdatePrivatePluginTarget) =>
					entitlements.require("pro").pipe(
						Effect.andThen(
							updatePrivateUnlocked({
								...input,
								initiator: { source: "update", approved: input.approved, approver: input.approver },
							}).pipe(
								Effect.map((updated) =>
									updated.status === "pending"
										? { status: updated.status, pluginId: updated.pluginId }
										: { id: updated.id, status: updated.status, pluginId: updated.pluginId },
								),
								holdApprovalRefusal,
								structureOwnedPluginFailure,
								releaseApprovalRefusal,
							),
						),
					),
			);

			/** Queues the rebuild job when the plugin's active revision was built for another release. */
			const queueRebuildIfStale = Effect.fn("PluginInstallationService.queueRebuildIfStale")(
				function* (pluginId: string) {
					const built = yield* repository.findBuiltRelease(pluginId);
					yield* queueStaleBuildRebuild(jobs, built === null ? [] : [built]);
				},
			);

			/** The caller's pending activation, still as reviewed at `reviewRevision`. */
			const findDecidedPendingActivation = Effect.fn(
				"PluginInstallationService.findDecidedPendingActivation",
			)(function* (input: PendingActivationDecision) {
				const pending = yield* pendingActivations.find({
					ownerUserId: input.userId,
					id: input.pendingActivationId,
				});
				if (!pending) {
					return yield* new PluginNotFoundError({
						reason: { code: "pending-activation-not-found" },
					});
				}
				if (pending.reviewRevision !== input.reviewRevision) {
					return yield* staleReview();
				}
				return pending;
			});

			/**
			 * The caller's pending activation, still as reviewed at `reviewRevision` and against the
			 * plugin's active revision it was reviewed against.
			 */
			const findReviewedPendingActivation = Effect.fn(
				"PluginInstallationService.findReviewedPendingActivation",
			)(function* (input: PendingActivationDecision) {
				const pending = yield* findDecidedPendingActivation(input);
				if ((yield* repository.findActiveRevisionId(pending.pluginId)) !== pending.baseRevisionId) {
					return yield* staleReview();
				}
				return pending;
			});

			const approvePendingActivationUnlocked = Effect.fn(
				"PluginInstallationService.approvePendingActivationUnlocked",
			)(function* (input: PendingActivationDecision) {
				const pending = yield* findReviewedPendingActivation(input);
				const activated = yield* activateReviewed({
					config: undefined,
					userId: input.userId,
					approvedImpact: pending.review.impact,
					baseRevisionId: pending.baseRevisionId,
					fence: Effect.asVoid(findReviewedPendingActivation(input)),
					staged: { pluginId: pending.pluginId, pluginRevisionId: pending.revisionId },
					stale: (recounted) =>
						pendingActivations
							.upsert({
								source: pending.source,
								pluginId: pending.pluginId,
								revisionId: pending.revisionId,
								ownerUserId: pending.ownerUserId,
								baseRevisionId: pending.baseRevisionId,
								review: { ...pending.review, ...recounted },
							})
							.pipe(Effect.asVoid),
				});
				if (activated.lifecycle) {
					yield* dispatchLifecycle(activated.lifecycle);
				}
				yield* queueRebuildIfStale(pending.pluginId);
				return { id: activated.id, pluginId: PluginId.make(pending.pluginId) };
			});

			/** Activates the caller's pending revision, installing a plugin that was only pending. */
			const approvePendingActivation = Effect.fn(
				"PluginInstallationService.approvePendingActivation",
			)((input: PendingActivationDecision) =>
				entitlements
					.require("pro")
					.pipe(
						Effect.andThen(requireApprovalInRyot(input)),
						Effect.andThen(
							approvePendingActivationUnlocked(input).pipe(structureOwnedPluginFailure),
						),
					),
			);

			/**
			 * Discards the caller's pending revision; a plugin that was only pending becomes inactive unless
			 * it has a workspace. A declined rebuild counts as this release's failed rebuild, so the plugin
			 * needs updating.
			 */
			const declinePendingActivation = Effect.fn(
				"PluginInstallationService.declinePendingActivation",
			)((input: PendingActivationDecision) =>
				entitlements.require("pro").pipe(
					Effect.andThen(requireApprovalInRyot(input)),
					Effect.andThen(
						transaction(
							input.userId,
							Effect.gen(function* () {
								yield* repository.lockIngestionForUser(input.userId);
								const pending = yield* findDecidedPendingActivation(input);
								yield* pendingActivations.deleteForPlugin(pending.pluginId);
								const active = yield* repository.findActiveRevisionId(pending.pluginId);
								if (active === null) {
									if (!(yield* workspaces.exists(pending.pluginId))) {
										yield* repository.deactivate(pending.pluginId);
									}
								} else if (pending.source === "rebuild" && active === pending.baseRevisionId) {
									const current = yield* repository.findPrivateTargetForUser(
										pending.pluginId,
										input.userId,
									);
									if (current) {
										yield* repository.recordRebuildFailure({
											pluginId: current.id,
											release: yield* ServerRelease,
											contentHash: current.contentHash,
										});
									}
								} else {
									yield* queueRebuildIfStale(pending.pluginId);
								}
							}),
						),
					),
				),
			);

			/** The revision the caller's workspace built at `draftRevision`, while it is the workspace's build. */
			const findBuiltDraft = Effect.fn("PluginInstallationService.findBuiltDraft")(function* (
				input: DraftActivationTarget,
			) {
				const pluginId = PluginId.make(input.pluginId);
				const workspace = yield* workspaces.find({ pluginId, ownerUserId: input.userId });
				if (!workspace) {
					return yield* new PluginNotFoundError({ reason: { pluginId, code: "plugin-not-found" } });
				}
				if (
					workspace.builtRevisionId === null ||
					workspace.builtDraftRevision !== input.draftRevision
				) {
					return yield* new PluginConflictError({
						reason: {
							pluginId,
							code: "draft-revision-stale",
							draftRevision: workspace.draftRevision,
						},
					});
				}
				return workspace.builtRevisionId;
			});
			/**
			 * A built draft revision of the caller's plugin, reviewed against its active revision, or the
			 * last revision of a plugin that was uninstalled.
			 */
			const reviewBuiltDraft = Effect.fn("PluginInstallationService.reviewBuiltDraft")(function* (
				userId: UserId,
				pluginId: string,
				revisionId: string,
			) {
				const target =
					(yield* repository.findPrivateTargetForUser(pluginId, userId)) ??
					(yield* repository.findPrivateTargetForUser(pluginId, userId, "inactive"));
				const stored = yield* repository.findRevision(revisionId);
				const revision: ReviewedRevision = {
					scripts: stored.scripts,
					manifest: stored.manifest,
					compiledClient: { imports: stored.imports },
					catalogs: yield* repository.listRevisionCatalogs(revisionId),
				};
				return {
					target,
					revision,
					contentHash: stored.contentHash,
					review: yield* reviewCandidate(revision, target ?? undefined),
				};
			});

			/** What activating the caller's workspace build at `draftRevision` would need approved. */
			const reviewDraft = Effect.fn("PluginInstallationService.reviewDraft")(
				(input: DraftActivationTarget) =>
					Effect.gen(function* () {
						const revisionId = yield* findBuiltDraft(input);
						return (yield* reviewBuiltDraft(input.userId, input.pluginId, revisionId)).review;
					}).pipe(structureOwnedPluginFailure),
			);

			/**
			 * Activates the caller's workspace build at `draftRevision` when it needs no approval or its
			 * approver approved its review, retiring the stored rows it rewrites; an approver's review that
			 * no longer covers it is stale. Otherwise the build waits as the plugin's pending activation,
			 * whose review counts its `untried` operations and queries. The workspace's draft stays as it
			 * is.
			 */
			const activateDraft = Effect.fn("PluginInstallationService.activateDraft")(
				(input: ActivationRequest & DraftActivationTarget & { readonly untried?: number }) =>
					entitlements.require("pro").pipe(
						Effect.andThen(
							Effect.gen(function* () {
								const { userId, pluginId } = input;
								const decided = yield* Effect.uninterruptible(
									transaction(
										userId,
										Effect.gen(function* () {
											yield* repository.lockIngestionForUser(userId);
											const revisionId = yield* findBuiltDraft(input);
											const { target, review, revision, contentHash } = yield* reviewBuiltDraft(
												userId,
												pluginId,
												revisionId,
											);
											const baseRevisionId =
												target === null ? null : yield* repository.findActiveRevisionId(pluginId);
											if (baseRevisionId === revisionId && target?.status === "active") {
												return { contentHash, status: "active" as const };
											}
											if (target !== null) {
												yield* assertEvolvable(target, revision.manifest);
											}
											const approved =
												!needsApproval(review) ||
												(input.approver &&
													input.approved !== undefined &&
													approvalCovers(input.approved, review));
											if (!approved && input.approver) {
												return yield* staleReview();
											}
											if (!approved) {
												yield* stagePendingActivation({
													userId,
													revision,
													pluginId,
													revisionId,
													baseRevisionId,
													source: "draft",
													review:
														input.untried === undefined
															? review
															: { ...review, untried: input.untried },
												});
												return { review, status: "pending" as const };
											}
											return {
												revisionId,
												contentHash,
												baseRevisionId,
												status: "approved" as const,
											};
										}),
									),
								);
								if (decided.status !== "approved") {
									return decided;
								}
								const activated = yield* activateReviewed({
									userId,
									config: undefined,
									stale: () => Effect.void,
									baseRevisionId: decided.baseRevisionId,
									approvedImpact: input.approved?.impact ?? [],
									staged: { pluginId, pluginRevisionId: decided.revisionId },
									fence: Effect.gen(function* () {
										yield* findBuiltDraft(input);
										if (
											(yield* repository.findActiveRevisionId(pluginId)) !== decided.baseRevisionId
										) {
											return yield* staleReview();
										}
										return yield* Effect.void;
									}),
								});
								if (activated.lifecycle) {
									yield* dispatchLifecycle(activated.lifecycle);
								}
								yield* queueRebuildIfStale(pluginId);
								return { status: "active" as const, contentHash: decided.contentHash };
							}).pipe(structureOwnedPluginFailure),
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
											const installed = yield* installPrivateUnlocked({
												...pluginPackage,
												config: {},
												userId: input.userId,
												initiator: unattendedPush,
											});
											const { status, pluginId, contentHash } = installed;
											return status === "pending"
												? { status, pluginId, contentHash }
												: { status, pluginId, contentHash, id: installed.id };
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
											initiator: unattendedPush,
											contentHash: fenced.contentHash,
											installationId: installation.id,
										});
									}),
								);
							}).pipe(
								// A push carries no configuration, which is all an approval refusal guards.
								Effect.catchTag("PluginApprovalRequired", Effect.die),
								structureOwnedPluginFailure,
							),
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
							initiator: { approver: false, source: "rebuild" },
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
						: yield* resolvePluginConfig(
								plugin.manifest.configSchema,
								state.config,
								payload.config,
							);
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
				if (isHidden !== state.isHidden) {
					yield* folds.queueRevisionReplay({ userId, pluginId });
				}
				return { pluginId, id: saved.id };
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
				const config = yield* resolvePluginConfig(
					normalized.manifest.configSchema,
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
					yield* dispatchLifecycle(updated.lifecycle);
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
								yield* folds.queueRevisionReplay({ userId, pluginId: removed.result.pluginId });
								yield* pendingActivations.deleteForPlugin(current.id);
								yield* workspaces.remove(current.id);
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
				reviewDraft,
				validateDraft,
				activateDraft,
				uninstallPlugin,
				saveUserSettings,
				pushPrivatePlugin,
				updateInstallation,
				updatePrivatePlugin,
				inspectPrivatePlugin,
				installPrivatePlugin,
				approvePendingActivation,
				declinePendingActivation,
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
