import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { collectMediaTracker } from "./media-tracker-collection";

export default defineOperation({
	input: MediaSourceInput,
	output: MediaSourceOutput,
	slug: "import.media_tracker",
	name: "Collect MediaTracker history",
	run: (input, host) => collectMediaTracker(input, host).pipe(Effect.map((output) => ({ output }))),
});
