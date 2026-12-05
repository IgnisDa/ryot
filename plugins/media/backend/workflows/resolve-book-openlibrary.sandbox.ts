import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import {
	MediaImportResolutionActivityInput,
	MediaImportResolutionActivityResult,
} from "../contracts/workflows";
import { resolutionActivityRun } from "../lib/resolution-activity";
import { resolve } from "../providers/book/openlibrary/shared";

export default defineOperation({
	run: resolutionActivityRun(resolve),
	name: "Resolve imported OpenLibrary book",
	input: MediaImportResolutionActivityInput,
	output: MediaImportResolutionActivityResult,
	slug: "media-import-resolve.book.openlibrary",
});
