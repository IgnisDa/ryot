import { Layer } from "effect";

import { ContentReportsRepository } from "./repository";
import { ContentReportsService } from "./service";

export const ContentReportsServiceLive = ContentReportsService.layer.pipe(
	Layer.provide(ContentReportsRepository.layer),
);
