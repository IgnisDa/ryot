import { Layer } from "effect";

import { ContentReportsRepository } from "#modules/content-reports/repository";
import { EventSchemaReaderLive } from "#modules/definitions/layer";
import { DefinitionRepository } from "#modules/definitions/repository";
import { EnrichmentRequests } from "#modules/entities/enrichment/requests";
import { TranslationsServiceLive } from "#modules/entities/localization/layer";
import { EntitiesRepositoryLive } from "#modules/entities/repository";
import { DomainWriteChecksLive } from "#modules/entities/write-context";
import { PluginRuntimeResolverLive } from "#modules/plugins/catalog/runtime-resolver";
import { RelationshipsRepository } from "#modules/relationships/repository";
import { ScriptExecutionServiceLive } from "#modules/scripts/layer";
import { SandboxRepository } from "#modules/scripts/registry/repository";

import { ProviderImportAdmission } from "./admission";
import { ProviderAssetAdmission, ProviderAssetJobLive } from "./asset-sync";
import { EntityImportWorkflowOperationsLive } from "./operations-workflow";
import { EntityPopulationJobLive } from "./population-job";
import { PopulationRequestJobLive } from "./population-request-job";
import { EntityPopulationTriggerLive } from "./population-trigger-live";

export const ProviderRouteDependencies = Layer.mergeAll(
	SandboxRepository.layer,
	ContentReportsRepository.layer,
	EntitiesRepositoryLive,
	EventSchemaReaderLive,
	ProviderImportAdmission.layer.pipe(Layer.provide(DomainWriteChecksLive)),
);

export const EntityRouteDependencies = Layer.mergeAll(
	EntitiesRepositoryLive,
	RelationshipsRepository.layer,
	DefinitionRepository.layer,
	EntityPopulationTriggerLive.pipe(Layer.provide(DomainWriteChecksLive)),
).pipe(Layer.provideMerge(EnrichmentRequests.layer));

export const EntityImportWorkflowOperationsProvidedLive = EntityImportWorkflowOperationsLive.pipe(
	Layer.provide(Layer.mergeAll(ScriptExecutionServiceLive, DomainWriteChecksLive)),
	Layer.provide(PluginRuntimeResolverLive),
	Layer.provide(DefinitionRepository.layer),
	Layer.provide(ProviderAssetAdmission.layer),
);

export const ProviderAssetJobProvidedLive = ProviderAssetJobLive.pipe(
	Layer.provide(
		Layer.mergeAll(EntitiesRepositoryLive, PluginRuntimeResolverLive, SandboxRepository.layer),
	),
);

export const EntityPopulationJobProvidedLive = EntityPopulationJobLive.pipe(
	Layer.provide(
		Layer.mergeAll(
			DefinitionRepository.layer,
			EntitiesRepositoryLive,
			TranslationsServiceLive,
			DomainWriteChecksLive,
			EnrichmentRequests.layer,
		),
	),
);

export const PopulationRequestJobProvidedLive = PopulationRequestJobLive.pipe(
	Layer.provide(
		EntityPopulationTriggerLive.pipe(
			Layer.provide(Layer.merge(ScriptExecutionServiceLive, DomainWriteChecksLive)),
			Layer.provide(EnrichmentRequests.layer),
		),
	),
	Layer.provide(Layer.merge(EntitiesRepositoryLive, PluginRuntimeResolverLive)),
);
