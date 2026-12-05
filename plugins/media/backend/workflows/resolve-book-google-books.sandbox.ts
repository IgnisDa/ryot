import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import {
	MediaImportResolutionActivityInput,
	MediaImportResolutionActivityResult,
} from "../contracts/workflows";
import { resolutionActivityRun } from "../lib/resolution-activity";
import { resolve } from "../providers/book/google-books/shared";

export default defineOperation({
	run: resolutionActivityRun(resolve),
	input: MediaImportResolutionActivityInput,
	name: "Resolve imported Google Books book",
	output: MediaImportResolutionActivityResult,
	slug: "media-import-resolve.book.google-books",
});
