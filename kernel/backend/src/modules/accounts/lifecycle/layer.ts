import { Layer } from "effect";

import { AuthServiceLive } from "#modules/accounts/auth/layer";
import { UserBootstrapLive } from "#modules/accounts/provisioning/layer";
import { ObjectStorageServiceLive } from "#modules/assets/layer";
import { EnrichmentRequests } from "#modules/entities/enrichment/requests";
import { IngestionExecutionLive } from "#modules/imports/layer";
import { HmacSigner } from "#platform/storage/hmac-signer";

import { UserLifecycleJobLive, UserLifecycleJobOperationsLive } from "./job";
import { UserLifecycleRepository } from "./repository";
import { UserLifecycleService } from "./service";

export const UserLifecycleServiceLive = UserLifecycleService.layer.pipe(
	Layer.provide(Layer.mergeAll(AuthServiceLive, UserLifecycleRepository.layer, HmacSigner.layer)),
);

const UserLifecycleJobOperationsProvidedLive = UserLifecycleJobOperationsLive.pipe(
	Layer.provide(
		Layer.mergeAll(
			AuthServiceLive,
			UserLifecycleRepository.layer,
			ObjectStorageServiceLive,
			UserBootstrapLive,
			IngestionExecutionLive,
			EnrichmentRequests.layer,
		),
	),
);

export const UserLifecycleJobProvidedLive = UserLifecycleJobLive.pipe(
	Layer.provide(UserLifecycleJobOperationsProvidedLive),
);
