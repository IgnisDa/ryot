import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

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
