import { PluginConflictError } from "@ryot-io/contract/modules/plugins/schemas";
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
import { archiveSource, checkedPluginSource, normalizePluginPackage } from "./pipeline";
import { PluginRepository } from "./repository";
import { PluginRevisionActivation } from "./revision-activation";
import { validateAdditiveSchemaEvolution } from "./schema-evolution";
import { type IndexedSystemPlugin, readSystemPlugin } from "./system";
import { validateSystemPluginDeployment } from "./system-set";
import type { NormalizedPlugin, PluginSource, StoredPlugin } from "./types";
import {
	decodePluginManifest,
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

export class PluginIngestionService extends Context.Service<PluginIngestionService>()(
	"@ryot-io/kernel-backend/modules/plugins/packages/ingestion-service/PluginIngestionService",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const repository = yield* PluginRepository;
			const activation = yield* PluginRevisionActivation;
			const definitions = yield* DefinitionRepository;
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
				const fingerprint = validationWorker.validatorHash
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
					.validateDefinitionSet(kernel, plugins)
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
				function* (normalized: NormalizedPlugin, previous: undefined | StoredPlugin) {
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
						ownerId: null,
						scope: "system",
					});
					yield* activation.activated(pluginId);
					return pluginId;
				},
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

			return { synchronizeSystemPlugins };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
