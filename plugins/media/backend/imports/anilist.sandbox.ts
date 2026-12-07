import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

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
