import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { ownServiceFailure } from "../lib/service-failure";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { collectMediaTracker } from "./media-tracker-collection";

export default defineOperation({
	input: MediaSourceInput,
	output: MediaSourceOutput,
	slug: "import.media_tracker",
	name: "Collect MediaTracker history",
	run: (input, host) =>
		collectMediaTracker(input, host).pipe(
			Effect.mapBoth({
				onSuccess: (output) => ({ output }),
				onFailure: (error) => ownServiceFailure("MediaTracker", error),
			}),
		),
});
