import { Layer } from "effect";

import {
	DataImportAdmissionLive,
	ImportsServiceLive,
	IngestionRetirementLive,
	IntegrationIngestionLive,
} from "#modules/imports/layer";
import { OAuthConnectionsServiceLive } from "#modules/oauth-connections/layer";
import { IngestionReadinessService } from "#modules/plugins/catalog/readiness-service";
import { SourceCatalog } from "#modules/plugins/catalog/sources";

import { IntegrationsRepository } from "./repository";
import { IntegrationsService } from "./service";
import { IntegrationSyncJobLive } from "./sync-job-live";

export const IntegrationsServiceLive = IntegrationsService.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			ImportsServiceLive,
			SourceCatalog.layer,
			IntegrationsRepository.layer,
			OAuthConnectionsServiceLive,
			DataImportAdmissionLive,
			IngestionReadinessService.layer,
			IntegrationIngestionLive,
			IngestionRetirementLive,
		),
	),
);

export const IntegrationSyncJobProvidedLive = IntegrationSyncJobLive.pipe(
	Layer.provide(IntegrationsServiceLive),
);
