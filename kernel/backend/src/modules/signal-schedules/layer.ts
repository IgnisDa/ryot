import { Layer } from "effect";

import { ChangeSetsLive } from "#modules/changes/layer";
import { RyotQLService } from "#modules/ryotql/service";

import { SignalScheduleWorker } from "./worker";

export const SignalScheduleWorkerLive = SignalScheduleWorker.layer.pipe(
	Layer.provide(Layer.mergeAll(RyotQLService.layer, ChangeSetsLive)),
);
