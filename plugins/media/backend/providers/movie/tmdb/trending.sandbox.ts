import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import { trending } from "./shared";

export default defineOperation({
	run: trending.run,
	input: trending.input,
	output: trending.output,
	name: "TMDB Movie Trending",
	slug: "movie.tmdb.trending",
});
