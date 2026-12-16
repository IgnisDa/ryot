import { Layer } from "effect";

import { PluginRuntimeResolverLive } from "#modules/plugins/catalog/runtime-resolver";
import { WorkflowEngineStore } from "#platform/workflow/engine-store";

import { PluginCronSchedulerLive, PluginCronService } from "./plugin-cron";

export const PluginCronServiceLive = PluginCronService.layer.pipe(
	Layer.provide(PluginRuntimeResolverLive),
);

export const PluginCronSchedulerProvidedLive = PluginCronSchedulerLive.pipe(
	Layer.provide(PluginCronServiceLive),
	Layer.provide(WorkflowEngineStore.layer),
);
