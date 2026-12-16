import { defineWorkflow } from "@ryot-io/plugin-backend-sdk/workflow";

import { MediaRefreshSweepInput, MediaRefreshSweepOutput } from "../contracts/workflows";
import { refreshSweep, refreshSweepCheckpoint } from "./refresh-sweep";

export default defineWorkflow({
	input: MediaRefreshSweepInput,
	slug: "media-monitoring-sweep",
	name: "Media monitoring sweep",
	output: MediaRefreshSweepOutput,
	checkpoint: refreshSweepCheckpoint,
	run: refreshSweep({ mode: "refresh", targets: "monitored" }),
});
