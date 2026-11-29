import { defineActivity, defineManifest } from "@ryot-app/plugin-backend-sdk/workflow";

import {
	MediaImportResolutionActivityInput,
	MediaImportResolutionActivityResult,
} from "../contracts/workflows";
import { resolutionActivityRun } from "../lib/resolution-activity";
import { resolve } from "../providers/movie/tmdb/shared";

export const manifest = defineManifest({
	kind: "script",
	activity: true,
	name: "Resolve imported TMDB movie",
	slug: "media-import-resolve.movie.tmdb",
});

export default defineActivity({
	manifest,
	run: resolutionActivityRun(resolve),
	input: MediaImportResolutionActivityInput,
	output: MediaImportResolutionActivityResult,
});
