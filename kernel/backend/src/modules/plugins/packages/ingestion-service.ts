import {
	PluginConflictError,
	PluginNotFoundError,
	PluginRequestError,
} from "@ryot-io/contract/modules/plugins/schemas";
import { PluginId } from "@ryot-io/contract/schema/brands";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { encodeJsonOrDie } from "@ryot-io/ts-utils/json";
import { Context, Effect, Layer } from "effect";

import { kernelScripts } from "#modules/definitions/builtin-scripts";
import { DefinitionRepository } from "#modules/definitions/repository";
import { DatabaseSession } from "#platform/db/session";

import { PluginCatalogInvalidator } from "../catalog/events";
import { PluginInstallationRepository } from "../installations/repository";
import {
	PluginIngestionRetirement,
	quarantinePackageConflicts,
	retireQuarantinedInstallations,
} from "./ingestion-retirement";
import {
	archiveSource,
	checkedPluginSource,
	normalizePluginPackage,
	structurePluginFailure,
	validationDiagnostics,
} from "./pipeline";
import { PluginRepository } from "./repository";
import { PluginRevisionActivation } from "./revision-activation";
import { validateAdditiveSchemaEvolution } from "./schema-evolution";
import { type IndexedSystemPlugin, readSystemPlugin, SystemPlugins } from "./system";
import { validateSystemPluginDeployment } from "./system-set";
import type { NormalizedPlugin, PluginSource, StoredPlugin } from "./types";
import {
	decodePluginManifest,
	incompatibleRevisionConflict,
	PluginValidationError,
	validateImportSourceInputSchemas,
	validateIntegrationProviderSettingsSchemas,
	validatePluginExecutableScripts,
	validatePluginManifestPolicy,
	validatePluginManifestReferences,
	validatePluginScriptEntries,
	validateSignalSchemaFormatterReferences,
} from "./validation";
import { type PluginValidationSession, PluginValidationWorker } from "./validation-worker";

const toSystemPluginItem = (plugin: Pick<NormalizedPlugin, "manifest" | "contentHash">) => ({
	...plugin.manifest.metadata,
	contentHash: plugin.contentHash,
});

export class PluginIngestionService extends Context.Service<PluginIngestionService>()(
	"@ryot-io/kernel-backend/modules/plugins/packages/ingestion-service/PluginIngestionService",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const repository = yield* PluginRepository;
			const activation = yield* PluginRevisionActivation;
			const definitions = yield* DefinitionRepository;
			const systemPlugins = yield* SystemPlugins;
			const invalidator = yield* PluginCatalogInvalidator;
			const installations = yield* PluginInstallationRepository;
			const retirement = yield* PluginIngestionRetirement;
			const validationWorker = yield* PluginValidationWorker;
			const kernelSignalSlugs = new Set(
				kernelDefinitionSource().signalSchemas.map(({ slug }) => slug),
			);
			const validateSystemSet = Effect.fn("PluginIngestionService.validateSystemSet")(function* (
				worker: PluginValidationSession,
				plugins: ReadonlyArray<StoredPlugin>,
				changedPluginIds?: ReadonlySet<string>,
			) {
				const kernel = yield* definitions.readKernelSource;
				yield* Effect.try({
					try: () => validateSystemPluginDeployment(plugins),
					catch: (error) => new PluginValidationError({ issues: [String(error)] }),
				});
				yield* validateSignalSchemaFormatterReferences(
					kernel.signalSchemas,
					kernelScripts,
					kernelSignalSlugs,
				);
				yield* Effect.forEach(
					plugins,
					(plugin) =>
						validatePluginManifestReferences(plugin.manifest).pipe(
							Effect.andThen(validateIntegrationProviderSettingsSchemas(plugin.manifest)),
							Effect.andThen(validateImportSourceInputSchemas(plugin.manifest)),
							Effect.andThen(validatePluginExecutableScripts(plugin)),
						),
					{ discard: true },
				);
				const fingerprint =
					!changedPluginIds && validationWorker.validatorHash
						? sha256Hex(
								yield* encodeJsonOrDie({
									kernel,
									validator: validationWorker.validatorHash,
									plugins: plugins.map(({ id, scope, manifest, contentHash }) => ({
										id,
										scope,
										manifest,
										contentHash,
									})),
								}),
							)
						: undefined;
				if (fingerprint && (yield* repository.hasValidatedSystemDefinitions(fingerprint))) {
					return;
				}
				yield* worker
					.validateDefinitionSet(
						kernel,
						plugins,
						changedPluginIds && { scope: "system", pluginIds: changedPluginIds },
					)
					.pipe(Effect.catchTag("CompilerWorkerUnavailable", Effect.die));
				if (fingerprint) {
					yield* repository.recordSystemDefinitionValidation(fingerprint);
				}
			});
			const inTransaction = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
				Effect.uninterruptible(
					database.transaction(repository.lockIngestion().pipe(Effect.andThen(effect))),
				);
			// The worker is leased before the ingestion lock, so a lock holder never waits for it.
			const withValidationWorker = <A, E, R>(
				use: (worker: PluginValidationSession) => Effect.Effect<A, E, R>,
			) =>
				Effect.scoped(
					validationWorker.session.pipe(
						// The validation pool's queue is unbounded, so a lease never finds it full.
						Effect.catchTag("CompilerWorkerUnavailable", Effect.die),
						Effect.flatMap(use),
					),
				);
			const prepareSource = Effect.fn("PluginIngestionService.prepareSource")(function* (
				worker: PluginValidationSession,
				source: PluginSource,
			) {
				const manifest = yield* decodePluginManifest(source.manifest);
				const contentHash = yield* worker
					.checkSource(source)
					.pipe(Effect.catchTag("CompilerWorkerUnavailable", Effect.die));
				yield* validatePluginManifestPolicy(manifest, { scope: "system" });
				yield* validatePluginScriptEntries(manifest);
				return checkedPluginSource(manifest, source, contentHash);
			});

			const persistSystemChange = Effect.fn("PluginIngestionService.persistSystemChange")(
				function* (
					normalized: NormalizedPlugin,
					previous: null | undefined | StoredPlugin,
					target?: { readonly pluginId: string },
				) {
					if (previous) {
						yield* validateAdditiveSchemaEvolution(previous.manifest, normalized.manifest);
						const declarations = yield* repository.findReferencedRemovedDeclarations(
							previous,
							normalized.manifest,
						);
						if (declarations.length > 0) {
							return yield* new PluginConflictError({
								reason: {
									declarations,
									pluginId: PluginId.make(previous.id),
									code: "referenced-definition-incompatible",
								},
							});
						}
					}
					const pluginId = yield* repository.persist(normalized, {
						...(target ? { pluginId: target.pluginId } : {}),
						ownerId: null,
						scope: "system",
					});
					yield* activation.activated(pluginId);
					return pluginId;
				},
			);
			const ingestSystemPluginUnlocked = Effect.fn(
				"PluginIngestionService.ingestSystemPluginUnlocked",
			)(function* (
				worker: PluginValidationSession,
				normalizedSource: Effect.Success<ReturnType<typeof prepareSource>>,
				target?: { readonly pluginId: string; readonly expectedContentHash: string },
				createOnly = false,
			) {
				const { manifest, contentHash } = normalizedSource;
				const packageId = manifest.metadata.packageId;
				const selected = target
					? yield* repository.findActiveSystemPluginById(target.pluginId)
					: undefined;
				if (selected && selected.packageId !== packageId) {
					return yield* new PluginRequestError({
						reason: {
							packageId,
							code: "package-id-mismatch",
							pluginId: PluginId.make(selected.id),
							expectedPackageId: selected.packageId,
						},
					});
				}
				const cached = yield* repository.findByContentHash({
					packageId,
					...(target ? { pluginId: target.pluginId } : {}),
					contentHash,
					ownerId: null,
					scope: "system",
				});
				if (cached && !target && !createOnly) {
					const committed = yield* inTransaction(
						Effect.gen(function* () {
							const plugins = yield* repository.listActiveSystemPlugins();
							const authoritative = plugins.find(
								(plugin) => plugin.packageId === packageId && plugin.contentHash === contentHash,
							);
							if (!authoritative) {
								return null;
							}
							yield* repository.resolveEnvironmentConfig(authoritative);
							yield* invalidator.all;
							const quarantined = yield* quarantinePackageConflicts(
								installations,
								invalidator,
								packageId,
							);
							return { quarantined, authoritative };
						}),
					);
					if (committed) {
						yield* retireQuarantinedInstallations(retirement, committed.quarantined);
						return committed.authoritative;
					}
				}

				const normalized = normalizePluginPackage(normalizedSource);
				const stored = yield* inTransaction(
					Effect.gen(function* () {
						const previous = target
							? yield* repository.findActiveSystemPluginById(target.pluginId)
							: yield* repository.findActiveSystemPluginByPackageId(packageId);
						if (createOnly && previous) {
							return yield* new PluginConflictError({
								reason: { packageId, code: "already-installed" },
							});
						}
						if (target && (!previous || previous.contentHash !== target.expectedContentHash)) {
							return yield* new PluginConflictError({
								reason: { code: "source-revision-stale", pluginId: PluginId.make(target.pluginId) },
							});
						}
						if (previous && previous.packageId !== packageId) {
							return yield* new PluginRequestError({
								reason: {
									packageId,
									code: "package-id-mismatch",
									pluginId: PluginId.make(previous.id),
									expectedPackageId: previous.packageId,
								},
							});
						}
						const pluginId = yield* persistSystemChange(normalized, previous, target);
						const plugins = yield* repository.listActiveSystemPlugins();
						yield* validateSystemSet(worker, plugins, new Set([pluginId]));
						const entry = plugins.find((plugin) => plugin.id === pluginId);
						if (!entry) {
							return yield* new PluginValidationError({
								issues: [`System plugin ${packageId} is not active after ingestion`],
							});
						}
						yield* repository.resolveEnvironmentConfig(entry);
						yield* invalidator.all;
						const quarantined = yield* quarantinePackageConflicts(
							installations,
							invalidator,
							packageId,
						);
						return { entry, quarantined };
					}),
				);
				yield* retireQuarantinedInstallations(retirement, stored.quarantined);
				return stored.entry;
			});
			const ingestSystemPlugin = Effect.fn("PluginIngestionService.ingestSystemPlugin")(
				(source: PluginSource) =>
					withValidationWorker((worker) =>
						prepareSource(worker, source).pipe(
							Effect.flatMap((prepared) => ingestSystemPluginUnlocked(worker, prepared)),
						),
					).pipe(structurePluginFailure),
			);

			const prepareBundledSource = Effect.fnUntraced(function* (
				worker: PluginValidationSession,
				source: PluginSource | IndexedSystemPlugin,
				initial: ReadonlyArray<StoredPlugin>,
			) {
				if (!("bytes" in source)) {
					const checked = yield* prepareSource(worker, source);
					return {
						checked,
						contentHash: checked.contentHash,
						packageId: checked.manifest.metadata.packageId,
					};
				}
				const { packageId } = source.manifest.metadata;
				const { contentHash } = source;
				if (
					initial.some(
						(plugin) => plugin.packageId === packageId && plugin.contentHash === contentHash,
					)
				) {
					return { packageId, contentHash };
				}
				const pkg = yield* readSystemPlugin(source.bytes);
				return {
					packageId,
					contentHash,
					checked: checkedPluginSource(pkg.manifest, archiveSource(pkg), contentHash),
				};
			});

			const synchronizeSystemPlugins = Effect.fn("PluginIngestionService.synchronizeSystemPlugins")(
				<E, R>(
					sources: ReadonlyArray<PluginSource | IndexedSystemPlugin>,
					replaceKernel: Effect.Effect<void, E, R>,
				) =>
					withValidationWorker((worker) =>
						Effect.gen(function* () {
							const initial = yield* repository.listActiveSystemPlugins();
							const prepared = yield* Effect.forEach(sources, (source) =>
								prepareBundledSource(worker, source, initial),
							);
							const quarantined = yield* inTransaction(
								Effect.gen(function* () {
									yield* replaceKernel;
									const installed = yield* repository.listActiveSystemPlugins();
									let changed = false;
									for (const entry of prepared) {
										const previous = installed.find(
											(plugin) => plugin.packageId === entry.packageId,
										);
										if (previous?.contentHash === entry.contentHash) {
											continue;
										}
										if (!("checked" in entry)) {
											return yield* new PluginValidationError({
												issues: ["Bundled plugin changed during startup: " + entry.packageId],
											});
										}
										yield* persistSystemChange(normalizePluginPackage(entry.checked), previous);
										changed = true;
									}
									const active = changed ? yield* repository.listActiveSystemPlugins() : installed;
									yield* validateSystemSet(worker, active);
									yield* repository.resolveEnvironmentConfigs();
									yield* invalidator.all;
									return yield* Effect.forEach(prepared, ({ packageId }) =>
										quarantinePackageConflicts(installations, invalidator, packageId),
									);
								}),
							);
							yield* retireQuarantinedInstallations(retirement, quarantined.flat());
						}),
					),
			);

			const listPlugins = Effect.fn("PluginIngestionService.listPlugins")(function* () {
				const plugins = yield* repository.listActiveSystemPlugins();
				return plugins.map(toSystemPluginItem);
			});

			const installPlugin = Effect.fn("PluginIngestionService.installPlugin")(function* (
				source: PluginSource,
			) {
				const installed = yield* withValidationWorker((worker) =>
					Effect.gen(function* () {
						const prepared = yield* prepareSource(worker, source);
						const packageId = prepared.manifest.metadata.packageId;
						if (yield* repository.findActiveSystemPluginByPackageId(packageId)) {
							return yield* new PluginConflictError({
								reason: { packageId, code: "already-installed" },
							});
						}
						return yield* ingestSystemPluginUnlocked(worker, prepared, undefined, true);
					}),
				).pipe(structurePluginFailure);
				return { pluginId: PluginId.make(installed.id) };
			});
			const updatePlugin = Effect.fn("PluginIngestionService.updatePlugin")(function* (
				input: PluginSource & { readonly pluginId: string; readonly contentHash: string },
			) {
				const installed = yield* withValidationWorker((worker) =>
					prepareSource(worker, input).pipe(
						Effect.flatMap((prepared) =>
							ingestSystemPluginUnlocked(worker, prepared, {
								pluginId: input.pluginId,
								expectedContentHash: input.contentHash,
							}),
						),
					),
				).pipe(structurePluginFailure);
				return { pluginId: PluginId.make(installed.id) };
			});

			const uninstallPlugin = Effect.fn("PluginIngestionService.uninstallPlugin")(
				function* (pluginId: string, activationId: string) {
					const localPluginId = PluginId.make(pluginId);
					const removed = yield* withValidationWorker((worker) =>
						inTransaction(
							Effect.gen(function* () {
								const receipt = yield* repository.findUninstalledActivation(activationId);
								if (receipt?.ownerId === null && receipt.pluginId === pluginId) {
									return receipt.pluginId;
								}
								const installed = yield* repository.listActiveSystemPlugins();
								const plugin = installed.find((candidate) => candidate.id === pluginId);
								if (!plugin || plugin.activationId !== activationId) {
									return yield* new PluginNotFoundError({
										reason: { pluginId: localPluginId, code: "plugin-not-found" },
									});
								}
								if (systemPlugins.packageIds.has(plugin.packageId)) {
									return yield* new PluginConflictError({
										reason: { code: "system-plugin", pluginId: localPluginId },
									});
								}
								if (yield* repository.hasIntegrationReferences({ pluginId: plugin.id })) {
									return yield* new PluginConflictError({
										reason: { pluginId: localPluginId, code: "integration-referenced" },
									});
								}
								if (yield* repository.hasEntityReferences(plugin.id)) {
									return yield* new PluginConflictError({
										reason: { pluginId: localPluginId, code: "entity-referenced" },
									});
								}
								if (yield* repository.hasDefinitionReferences(plugin.id)) {
									return yield* new PluginConflictError({
										reason: { pluginId: localPluginId, code: "entity-referenced" },
									});
								}
								const dangling = yield* validateSystemSet(
									worker,
									installed.filter((candidate) => candidate.id !== pluginId),
									new Set(),
								).pipe(
									Effect.as(null),
									Effect.catchTag("PluginValidationError", (error) => Effect.succeed(error)),
								);
								if (dangling) {
									return yield* new PluginConflictError({
										reason: {
											pluginId: localPluginId,
											code: "definition-referenced",
											diagnostics: validationDiagnostics(dangling),
										},
									});
								}
								yield* repository.deactivate(plugin.id);
								yield* invalidator.all;
								return plugin.id;
							}),
						),
					);
					return { pluginId: PluginId.make(removed) };
				},
				Effect.catchTag("PluginRevisionIncompatibleError", (error) =>
					Effect.fail(incompatibleRevisionConflict(error)),
				),
			);

			return {
				listPlugins,
				updatePlugin,
				installPlugin,
				uninstallPlugin,
				ingestSystemPlugin,
				synchronizeSystemPlugins,

				findTestSupportOperationResult: repository.findTestSupportOperationResult,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
