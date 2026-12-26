import { Effect, Layer } from "effect";

import { JobQueue } from "#platform/jobs/queue";
import { registerJobHandler } from "#platform/jobs/worker";

import { PluginInstallationService } from "../installations/service";
import { PluginRevisionRebuildJob, queuePluginRevisionRebuild } from "./rebuild-queue";

export const PluginRevisionRebuildJobLive = registerJobHandler(PluginRevisionRebuildJob, () =>
	Effect.flatMap(PluginInstallationService, (installations) =>
		installations.rebuildStalePrivatePlugins(),
	),
);

export const PluginRevisionRebuildDispatcherLive = Layer.effectDiscard(
	Effect.flatMap(JobQueue, queuePluginRevisionRebuild).pipe(
		Effect.catchCause((cause) =>
			Effect.logError("plugin revision rebuild scheduling failed", cause),
		),
	),
);
