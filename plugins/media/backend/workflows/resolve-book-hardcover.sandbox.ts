import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import {
	MediaImportResolutionActivityInput,
	MediaImportResolutionActivityResult,
} from "../contracts/workflows";
import { resolutionActivityRun } from "../lib/resolution-activity";
import { resolve } from "../providers/book/hardcover/shared";

export default defineOperation({
	run: resolutionActivityRun(resolve),
	name: "Resolve imported Hardcover book",
	input: MediaImportResolutionActivityInput,
	slug: "media-import-resolve.book.hardcover",
	output: MediaImportResolutionActivityResult,
});
