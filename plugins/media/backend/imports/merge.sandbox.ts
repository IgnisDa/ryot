import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { mergeMediaRecords } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";

export default defineOperation({
	slug: "import.merge",
	input: MediaSourceInput,
	output: MediaSourceOutput,
	name: "Merge captured media records",
	run: (input) => mergeMediaRecords(input).pipe(Effect.map((output) => ({ output }))),
});
