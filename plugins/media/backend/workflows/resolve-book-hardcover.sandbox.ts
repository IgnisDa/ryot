import { defineActivity, defineManifest } from "@ryot-app/plugin-backend-sdk/workflow";

import {
	MediaImportResolutionActivityInput,
	MediaImportResolutionActivityResult,
} from "../contracts/workflows";
import { resolutionActivityRun } from "../lib/resolution-activity";
import { resolve } from "../providers/book/hardcover/shared";

export const manifest = defineManifest({
	kind: "script",
	activity: true,
	name: "Resolve imported Hardcover book",
	slug: "media-import-resolve.book.hardcover",
});

export default defineActivity({
	manifest,
	run: resolutionActivityRun(resolve),
	input: MediaImportResolutionActivityInput,
	output: MediaImportResolutionActivityResult,
});
