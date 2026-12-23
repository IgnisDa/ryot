import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { matchTmdbTitle } from "../lib/tmdb-title-match";
import { TitleResolutionInput, TitleResolutionOutput } from "./schemas";

export default defineOperation({
	input: TitleResolutionInput,
	output: TitleResolutionOutput,
	name: "Resolve Netflix titles",
	slug: "import.netflix-resolution",
	run: (input, host, execution) =>
		Effect.gen(function* () {
			const results: Array<(typeof TitleResolutionOutput.Type)["results"][number]> = [];
			for (const item of input.items) {
				const lookup = yield* matchTmdbTitle(
					{
						title: item.identifier,
						entitySchemaSlug:
							item.entitySchemaSlug === "show" || item.entitySchemaSlug === "movie"
								? item.entitySchemaSlug
								: undefined,
					},
					host,
					execution,
				).pipe(Effect.result);
				if (lookup._tag === "Success" && lookup.success) {
					const match = lookup.success;
					results.push({
						index: item.index,
						entityRef: {
							kind: "resolved",
							sourceLabel: match.title,
							externalId: match.externalId,
							providerSlug: match.providerSlug,
							entitySchemaSlug: match.entitySchemaSlug,
						},
					});
				} else {
					results.push({ entityRef: null, index: item.index });
				}
			}
			return { results };
		}).pipe(Effect.map((output) => ({ output }))),
});
