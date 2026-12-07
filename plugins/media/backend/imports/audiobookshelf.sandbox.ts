import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { recoverMediaApiTask } from "./api-collection";
import { collectAudiobookshelf } from "./audiobookshelf-collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";

export default defineOperation({
	input: MediaSourceInput,
	output: MediaSourceOutput,
	slug: "import.audiobookshelf",
	name: "Collect Audiobookshelf history",
	run: (input, host) =>
		collectAudiobookshelf(input, host).pipe(
			Effect.catch((error) => recoverMediaApiTask(input, error, "Audiobookshelf")),
			Effect.map((output) => ({ output })),
		),
});
