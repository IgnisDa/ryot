import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { recoverMediaApiTask } from "./api-collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { collectPlex } from "./plex-collection";

export default defineOperation({
	slug: "import.plex",
	input: MediaSourceInput,
	output: MediaSourceOutput,
	name: "Collect Plex history",
	run: (input, host) =>
		collectPlex(input, host).pipe(
			Effect.catch((error) => recoverMediaApiTask(input, error, "Plex")),
			Effect.map((output) => ({ output })),
		),
});
