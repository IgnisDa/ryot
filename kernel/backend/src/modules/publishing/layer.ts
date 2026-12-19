import { Effect, Layer } from "effect";

import { ManagedAssetsServiceLive, ObjectStorageServiceLive } from "#modules/assets/layer";
import { DefinitionCatalog } from "#modules/definitions/catalog";
import { registerJobHandler } from "#platform/jobs/worker";

import { PageEditions } from "./edition";
import { PageImages } from "./images";
import { PageRefresh, SectionRefreshJob } from "./refresh";
import { PublishingRepository } from "./repository";
import { PageResolver } from "./resolve";
import { PublishingService } from "./service";
import { PageSources } from "./sources";

const ResolverLive = PageResolver.layer.pipe(Layer.provide(DefinitionCatalog.layer));
const EditionsLive = PageEditions.layer.pipe(
	Layer.provide(
		PageImages.layer.pipe(
			Layer.provide(Layer.merge(ManagedAssetsServiceLive, ObjectStorageServiceLive)),
		),
	),
);

export const PublishingLive = Layer.merge(PublishingService.layer, PageRefresh.layer).pipe(
	Layer.provide(PageSources.layer),
	Layer.provide(Layer.merge(ResolverLive, EditionsLive)),
	Layer.provide(PublishingRepository.layer),
);

export const SectionRefreshJobLive = registerJobHandler(SectionRefreshJob, ({ section }) =>
	Effect.flatMap(PageRefresh, (refresh) => refresh.refresh(section)),
);
