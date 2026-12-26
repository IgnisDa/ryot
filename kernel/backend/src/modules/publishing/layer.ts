import { Effect, Layer } from "effect";

import { ManagedAssetsServiceLive, ObjectStorageServiceLive } from "#modules/assets/layer";
import { DefinitionCatalog } from "#modules/definitions/catalog";
import { registerJobHandler } from "#platform/jobs/worker";

import { PageRefresh, SectionRefreshJob } from "./refresh";
import { PublishingService } from "./service";

export const PublishingLive = Layer.merge(PublishingService.layer, PageRefresh.layer).pipe(
	Layer.provide(
		Layer.mergeAll(DefinitionCatalog.layer, ManagedAssetsServiceLive, ObjectStorageServiceLive),
	),
);

export const SectionRefreshJobLive = registerJobHandler(SectionRefreshJob, ({ section }) =>
	Effect.flatMap(PageRefresh, (refresh) => refresh.refresh(section)),
);
