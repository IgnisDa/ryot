import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";

import {
	MediaImportResolutionActivityInput,
	MediaImportResolutionActivityResult,
} from "../contracts/workflows";
import { resolutionActivityRun } from "../lib/resolution-activity";
import { resolve } from "../providers/movie/tmdb/shared";

export default defineOperation({
	name: "Resolve imported TMDB movie",
	run: resolutionActivityRun(resolve),
	slug: "media-import-resolve.movie.tmdb",
	input: MediaImportResolutionActivityInput,
	output: MediaImportResolutionActivityResult,
});
