import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import {
	MediaImportResolutionActivityInput,
	MediaImportResolutionActivityResult,
} from "../contracts/workflows";
import { resolutionActivityRun } from "../lib/resolution-activity";
import { resolve } from "../providers/show/tmdb/shared";

export default defineOperation({
	name: "Resolve imported TMDB show",
	run: resolutionActivityRun(resolve),
	slug: "media-import-resolve.show.tmdb",
	input: MediaImportResolutionActivityInput,
	output: MediaImportResolutionActivityResult,
});
