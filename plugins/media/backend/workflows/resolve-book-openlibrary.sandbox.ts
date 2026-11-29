import { defineActivity, defineManifest } from "@ryot-app/plugin-backend-sdk/workflow";

import {
	MediaImportResolutionActivityInput,
	MediaImportResolutionActivityResult,
} from "../contracts/workflows";
import { resolutionActivityRun } from "../lib/resolution-activity";
import { resolve } from "../providers/book/openlibrary/shared";

export const manifest = defineManifest({
	kind: "script",
	activity: true,
	name: "Resolve imported OpenLibrary book",
	slug: "media-import-resolve.book.openlibrary",
});

export default defineActivity({
	manifest,
	run: resolutionActivityRun(resolve),
	input: MediaImportResolutionActivityInput,
	output: MediaImportResolutionActivityResult,
});
