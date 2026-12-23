import { Layer } from "effect";

import { BackgroundSubmissionService } from "#/modules/background-submissions/service";
import { PluginOperationsService } from "#/modules/pages/bridge/operations";

export const BackgroundSubmissionsLive = BackgroundSubmissionService.layer.pipe(
	Layer.provide(PluginOperationsService.layer),
);
