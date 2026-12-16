import { defineWorkflow } from "@ryot-io/plugin-backend-sdk/workflow";

import { MediaRefreshSweepInput, MediaRefreshSweepOutput } from "../contracts/workflows";
import { refreshSweep, refreshSweepCheckpoint } from "./refresh-sweep";

export default defineWorkflow({
	input: MediaRefreshSweepInput,
	output: MediaRefreshSweepOutput,
	checkpoint: refreshSweepCheckpoint,
	slug: "media-suggestion-sources-sweep",
	name: "Media suggestion sources sweep",
	run: refreshSweep({ mode: "ensure", targets: "finished" }),
});
