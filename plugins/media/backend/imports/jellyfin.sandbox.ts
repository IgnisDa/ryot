import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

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
