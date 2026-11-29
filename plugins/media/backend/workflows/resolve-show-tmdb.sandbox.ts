import { defineActivity, defineManifest } from "@ryot-app/plugin-backend-sdk/workflow";

import {
	MediaImportResolutionActivityInput,
	MediaImportResolutionActivityResult,
} from "../contracts/workflows";
import { resolutionActivityRun } from "../lib/resolution-activity";
import { resolve } from "../providers/show/tmdb/shared";

export const manifest = defineManifest({
	kind: "script",
	activity: true,
	name: "Resolve imported TMDB show",
	slug: "media-import-resolve.show.tmdb",
});

export default defineActivity({
	manifest,
	run: resolutionActivityRun(resolve),
	input: MediaImportResolutionActivityInput,
	output: MediaImportResolutionActivityResult,
});
