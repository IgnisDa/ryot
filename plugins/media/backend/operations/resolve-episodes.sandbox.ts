import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import { ResolveEpisodesInput, ResolveEpisodesOutput } from "../../shared/integration-operations";
import { resolveEpisodes } from "./resolve-episodes";

export default defineOperation({
	name: "Resolve Episodes",
	slug: "resolve-episodes",
	input: ResolveEpisodesInput,
	output: ResolveEpisodesOutput,
	run: (input, host) =>
		resolveEpisodes(input.refs, host.executeRyotql).pipe(
			Effect.map((results) => ({ output: { results } })),
		),
	public: {
		auth: "user",
		demoAccess: "allowed",
		title: "Resolve episodes",
		hints: { readOnly: true, idempotent: true, destructive: false },
		description:
			"Look up existing show seasons, show episodes, or podcast episodes by parent and number or title. Returns an entity ID or null for each caller index without importing or changing entities.",
	},
});
