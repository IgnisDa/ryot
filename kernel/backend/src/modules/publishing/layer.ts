import { Effect, Layer } from "effect";

import { ManagedAssetsServiceLive, ObjectStorageServiceLive } from "#modules/assets/layer";
import { DefinitionCatalog } from "#modules/definitions/catalog";
import { registerJobHandler } from "#platform/jobs/worker";

import { PageRefresh, SectionRefreshJob } from "./refresh";
import { PageResolver } from "./resolve";
import { PublishingService } from "./service";

const ResolverLive = PageResolver.layer.pipe(Layer.provide(DefinitionCatalog.layer));
export const PublishingLive = Layer.merge(PublishingService.layer, PageRefresh.layer).pipe(
	Layer.provide(Layer.mergeAll(ResolverLive, ManagedAssetsServiceLive, ObjectStorageServiceLive)),
);

export const SectionRefreshJobLive = registerJobHandler(SectionRefreshJob, ({ section }) =>
	Effect.flatMap(PageRefresh, (refresh) => refresh.refresh(section)),
);
