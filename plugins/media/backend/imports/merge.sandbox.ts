import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import { mergeMediaRecords } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";

export default defineOperation({
	slug: "import.merge",
	input: MediaSourceInput,
	output: MediaSourceOutput,
	name: "Merge captured media records",
	run: (input) => mergeMediaRecords(input).pipe(Effect.map((output) => ({ output }))),
});
