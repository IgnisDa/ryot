import {
	defineOperationReference,
	defineWorkflow,
	Effect,
} from "@ryot-app/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-app/plugin-kit/effect";

import { MediaTrendingProviderOutput, MediaTrendingWorkflowOutput } from "../contracts/workflows";

const providerReference = <const Slug extends string>(operationSlug: Slug) =>
	defineOperationReference({
		operationSlug,
		input: Schema.Struct({}),
		output: MediaTrendingProviderOutput,
	});

const providers = [
	{ entitySchemaSlug: "movie", reference: providerReference("movie.tmdb.trending") },
	{ entitySchemaSlug: "show", reference: providerReference("show.tmdb.trending") },
] as const;

export default defineWorkflow({
	slug: "media-trending",
	input: Schema.Struct({}),
	name: "Media trending refresh",
	output: MediaTrendingWorkflowOutput,
	run: (_input, step) =>
		Effect.gen(function* () {
			let itemCount = 0;
			let providerCount = 0;
			for (const { reference, entitySchemaSlug } of providers) {
				const result = yield* step.activity(`fetch-${entitySchemaSlug}`, reference, {});
				if (result.status === "fetched") {
					itemCount += result.itemCount;
					providerCount += 1;
				}
			}
			return { output: { itemCount, providerCount, synced: providerCount > 0 } };
		}),
});
