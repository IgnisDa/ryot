import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Schema } from "@ryot-io/plugin-kit/effect";

import { MediaTrendingProviderOutput } from "../../../contracts/workflows";
import { runTmdbTrending } from "../../../lib/vendors/tmdb";

export default defineOperation({
	input: Schema.Struct({}),
	name: "TMDB Show Trending",
	slug: "show.tmdb.trending",
	output: MediaTrendingProviderOutput,
	run: (_input, host) =>
		runTmdbTrending(host, {
			language: "en",
			path: "/trending/tv/day",
			entitySchemaSlug: "show",
			providerSlug: "show.tmdb",
			nameKeys: ["name", "original_name"],
		}),
});
