import { Effect, Layer } from "effect";

import { ManagedAssetsServiceLive, ObjectStorageServiceLive } from "#modules/assets/layer";
import { DefinitionCatalog } from "#modules/definitions/catalog";
import { registerJobHandler } from "#platform/jobs/worker";

import { PageCapture } from "./capture";
import { PublishingRepository } from "./repository";
import { PageRefreshJob, PublishingService } from "./service";

export const PublishingLive = PublishingService.layer.pipe(
	Layer.provide(
		PageCapture.layer.pipe(
			Layer.provide(
				Layer.mergeAll(ManagedAssetsServiceLive, ObjectStorageServiceLive, DefinitionCatalog.layer),
			),
		),
	),
	Layer.provide(PublishingRepository.layer),
);

export const PageRefreshJobLive = registerJobHandler(PageRefreshJob, ({ page }) =>
	Effect.flatMap(PublishingService, (s) => s.updatePage(page)),
);
