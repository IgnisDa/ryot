import { Layer } from "effect";

import {
	DataImportAdmissionLive,
	ImportsServiceLive,
	IngestionRetirementLive,
	IntegrationIngestionLive,
} from "#modules/imports/layer";
import { OAuthConnectionsServiceLive } from "#modules/oauth-connections/layer";
import { IntegrationProviderCatalog } from "#modules/plugins/catalog/integration-providers";
import { IngestionReadinessService } from "#modules/plugins/catalog/readiness-service";

import { IntegrationOperationScopeResolverLive } from "./operation-scope-resolver-live";
import { IntegrationsRepository } from "./repository";
import { IntegrationsService } from "./service";
import { IntegrationSyncJobLive } from "./sync-job-live";

export const IntegrationsServiceLive = IntegrationsService.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			ImportsServiceLive,
			IntegrationProviderCatalog.layer,
			IntegrationsRepository.layer,
			OAuthConnectionsServiceLive,
			DataImportAdmissionLive,
			IngestionReadinessService.layer,
			IntegrationIngestionLive,
			IngestionRetirementLive,
		),
	),
);

export const IntegrationOperationScopeResolverProvidedLive =
	IntegrationOperationScopeResolverLive.pipe(Layer.provide(IntegrationsRepository.layer));

export const IntegrationSyncJobProvidedLive = IntegrationSyncJobLive.pipe(
	Layer.provide(IntegrationsServiceLive),
);
