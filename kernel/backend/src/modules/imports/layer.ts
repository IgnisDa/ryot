import { SandboxRunError } from "@ryot-app/contract/errors";
import { Effect, Layer } from "effect";

import { AuthRepository } from "#modules/accounts/auth/repository";
import { UploadServicesLive } from "#modules/assets/layer";
import { IngestionPayloads } from "#modules/assets/storage/ingestion-payloads";
import { ChangeSetsLive } from "#modules/changes/layer";
import { DefinitionRepository } from "#modules/definitions/repository";
import { EntitiesRepositoryLive } from "#modules/entities/repository";
import { ImportSourceCatalog } from "#modules/plugins/catalog/import-sources";
import { IngestionReadinessService } from "#modules/plugins/catalog/readiness-service";
import { PluginRuntimeResolverLive } from "#modules/plugins/catalog/runtime-resolver";
import { PluginInstallationRepository } from "#modules/plugins/installations/repository";
import { samePluginPin } from "#modules/scripts/authorization/principal";
import { ScriptExecutionService } from "#modules/scripts/executions/service";
import {
	SandboxPluginScriptResolverLive,
	ScriptExecutionServiceLive,
} from "#modules/scripts/layer";
import { SandboxRepository } from "#modules/scripts/registry/repository";

import { IngestionArtifactStagingLive } from "./artifact-staging";
import { IngestionCaptures } from "./capture-service";
import { DataImportAdmission } from "./data-admission";
import { IngestionExecution } from "./execution-service";
import { GenericImportChunksInstalledLive } from "./generic-import-workflow";
import { IntegrationEventFlushJobLive, IntegrationEventWrites } from "./integration-event-writes";
import { IntegrationIngestion } from "./integration-ingestion";
import { ImportsRepository } from "./repository";
import { IngestionRetirement } from "./retirement-service";
import { ImportSourceStateStore } from "./runtime/source-state-store";
import { ImportsService } from "./service";
import { ImportWorkflowPinning } from "./workflow-pinning";

export const IngestionArtifactStagingProvidedLive = IngestionArtifactStagingLive.pipe(
	Layer.provide(Layer.mergeAll(ImportsRepository.layer, IngestionCaptures.layer)),
);

export const ImportWorkflowPinningLive = Layer.effect(
	ImportWorkflowPinning,
	Effect.gen(function* () {
		const sandbox = yield* ScriptExecutionService;
		const repository = yield* ImportsRepository;
		return {
			release: sandbox.releaseWorkflowRegistration,
			preRegister: Effect.fn("ImportWorkflowPinning.preRegister")(function* (
				input: Parameters<ImportWorkflowPinning["Service"]["preRegister"]>[0],
			) {
				return yield* sandbox.preRegisterPluginWorkflow({
					...input,
					retain: (principal) =>
						Effect.gen(function* () {
							if (
								principal.scriptId !== input.expectedPins.scriptId ||
								!principal.pluginRevision ||
								!samePluginPin(principal.pluginRevision, input.expectedPins) ||
								input.executionId !== input.expectedPins.executionId
							) {
								return yield* new SandboxRunError({
									kind: "invalid-input",
									message: "Ingestion configuration changed before admission",
								});
							}
							yield* repository
								.reserveIngestionPins(
									input.scope,
									input.expectedPins,
									input.preparedRelease
										? {
												...input.preparedRelease,
												state: {
													...input.preparedRelease.state,
													pluginRevision: principal.pluginRevision,
												},
											}
										: undefined,
								)
								.pipe(
									Effect.mapError(
										(error) =>
											new SandboxRunError({ kind: "invalid-input", message: error.message }),
									),
								);
							return yield* Effect.void;
						}),
				});
			}),
		};
	}),
).pipe(Layer.provide(Layer.mergeAll(ScriptExecutionServiceLive, ImportsRepository.layer)));

export const IngestionExecutionLive = IngestionExecution.layer.pipe(
	Layer.provide(ImportWorkflowPinningLive),
);

export const IngestionRetirementLive = IngestionRetirement.layer.pipe(
	Layer.provide(
		Layer.mergeAll(IngestionExecutionLive, IngestionCaptures.layer, ImportsRepository.layer),
	),
);

export const IntegrationIngestionLive = IntegrationIngestion.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			ImportsRepository.layer,
			IngestionCaptures.layer,
			ImportSourceStateStore.layer,
			ImportWorkflowPinningLive,
			IngestionExecutionLive,
			IngestionReadinessService.layer,
			PluginInstallationRepository.layer,
			ScriptExecutionServiceLive,
			SandboxPluginScriptResolverLive,
		),
	),
);

export const DataImportAdmissionLive = DataImportAdmission.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			ImportsRepository.layer,
			UploadServicesLive,
			IngestionCaptures.layer,
			IngestionPayloads.layer,
			IngestionExecutionLive,
		),
	),
);

export const DataImportServicesLive = Layer.mergeAll(
	IngestionCaptures.layer,
	DefinitionRepository.layer,
	EntitiesRepositoryLive,
	ImportsRepository.layer,
	PluginRuntimeResolverLive,
	UploadServicesLive,
);

export const ImportsServiceLive = ImportsService.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			AuthRepository.layer,
			ImportsRepository.layer,
			UploadServicesLive,
			ImportSourceCatalog.layer,
			ImportSourceStateStore.layer,
			ImportWorkflowPinningLive,
			DataImportAdmissionLive,
			IngestionReadinessService.layer,
			PluginInstallationRepository.layer,
			IngestionExecutionLive,
		),
	),
);

const IntegrationEventWritesLive = IntegrationEventWrites.layer.pipe(Layer.provide(ChangeSetsLive));

export const IntegrationEventFlushJobProvidedLive = IntegrationEventFlushJobLive.pipe(
	Layer.provide(IntegrationEventWritesLive),
);

export const GenericImportChunksProvidedLive = GenericImportChunksInstalledLive.pipe(
	Layer.provide(
		Layer.mergeAll(
			DefinitionRepository.layer,
			EntitiesRepositoryLive,
			PluginRuntimeResolverLive,
			IngestionCaptures.layer,
			ImportsRepository.layer,
			SandboxRepository.layer,
			ImportSourceStateStore.layer,
			ChangeSetsLive,
			IntegrationEventWritesLive,
		),
	),
);
