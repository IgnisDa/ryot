import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import { ResolveEpisodesInput, ResolveEpisodesOutput } from "../../shared/integration-operations";
import { resolveEpisodes } from "../operations/resolve-episodes";

export default defineOperation({
	input: ResolveEpisodesInput,
	output: ResolveEpisodesOutput,
	slug: "import.resolve-episodes",
	name: "Resolve imported episodes",
	run: (input, host) =>
		resolveEpisodes(input.refs, host.executeRyotql).pipe(
			Effect.map((results) => ({ results })),
			Effect.map((output) => ({ output })),
		),
});
