import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Schema } from "@ryot-io/plugin-kit/effect";

import { MediaTrendingProviderOutput } from "../../../contracts/workflows";
import { runTmdbTrending } from "../../../lib/vendors/tmdb";

export default defineOperation({
	input: Schema.Struct({}),
	name: "TMDB Movie Trending",
	slug: "movie.tmdb.trending",
	output: MediaTrendingProviderOutput,
	run: (_input, host) =>
		runTmdbTrending(host, {
			language: "en",
			entitySchemaSlug: "movie",
			providerSlug: "movie.tmdb",
			path: "/trending/movie/day",
			nameKeys: ["title", "original_title"],
		}),
});
