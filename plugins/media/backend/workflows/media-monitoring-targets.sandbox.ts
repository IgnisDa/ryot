import { executeRyotqlRecipe } from "@ryot-app/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Effect } from "@ryot-app/plugin-kit/effect";

import {
	MediaMonitoringTargetsActivityInput,
	MediaMonitoringTargetsActivityOutput,
} from "../contracts/workflows";
import { mediaMonitoringSweepRecipe } from "../lib/media-monitoring-ryotql";

export default defineOperation({
	slug: "media-monitoring-targets",
	name: "List media monitoring targets",
	input: MediaMonitoringTargetsActivityInput,
	output: MediaMonitoringTargetsActivityOutput,
	run: (input, host) =>
		executeRyotqlRecipe(
			host.executeRyotql,
			mediaMonitoringSweepRecipe({ kind: "self" }),
			{},
			{ pages: { targets: { after: input.after, limit: input.limit } } },
		).pipe(Effect.map((output) => ({ output }))),
});
