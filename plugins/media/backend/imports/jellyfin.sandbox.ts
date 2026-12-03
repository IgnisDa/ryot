import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import { recoverMediaApiTask } from "./api-collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { collectJellyfin } from "./jellyfin-collection";

export default defineOperation({
	slug: "import.jellyfin",
	input: MediaSourceInput,
	output: MediaSourceOutput,
	name: "Collect Jellyfin history",
	run: (input, host) =>
		collectJellyfin(input, host).pipe(
			Effect.catch((error) => recoverMediaApiTask(input, error, "Jellyfin")),
			Effect.map((output) => ({ output })),
		),
});
