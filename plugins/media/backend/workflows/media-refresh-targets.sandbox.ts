import { executeRyotqlRecipe } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { MediaRefreshTargetsInput, MediaRefreshTargetsOutput } from "../contracts/workflows";
import {
	mediaFinishedTitlesSweepRecipe,
	mediaMonitoringSweepRecipe,
} from "../lib/media-refresh-ryotql";

const recipes = { monitored: mediaMonitoringSweepRecipe, finished: mediaFinishedTitlesSweepRecipe };

export default defineOperation({
	slug: "media-refresh-targets",
	input: MediaRefreshTargetsInput,
	output: MediaRefreshTargetsOutput,
	name: "List media refresh targets",
	run: (input, host) =>
		executeRyotqlRecipe(
			host.executeRyotql,
			recipes[input.targets]({ kind: "self" }),
			{},
			{ pages: { targets: { after: input.after, limit: input.limit } } },
		).pipe(Effect.map((output) => ({ output }))),
});
