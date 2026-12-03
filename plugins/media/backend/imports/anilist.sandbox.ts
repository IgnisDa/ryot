import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import { collectAnilist, normalizeAnilist } from "./anilist-collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";

export default defineOperation({
	slug: "import.anilist",
	input: MediaSourceInput,
	output: MediaSourceOutput,
	name: "Collect AniList export",
	run: (input) =>
		(input.action === "normalize" ? normalizeAnilist(input) : collectAnilist(input)).pipe(
			Effect.map((output) => ({ output })),
		),
});
