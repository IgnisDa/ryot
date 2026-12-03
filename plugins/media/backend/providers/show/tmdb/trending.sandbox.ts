import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import { trending } from "./shared";

export default defineOperation({
	run: trending.run,
	input: trending.input,
	output: trending.output,
	name: "TMDB Show Trending",
	slug: "show.tmdb.trending",
});
