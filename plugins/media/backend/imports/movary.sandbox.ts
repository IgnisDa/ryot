import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import { collectMediaCsv } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { adaptMovaryExports } from "./movary";

export default defineOperation({
	slug: "import.movary",
	input: MediaSourceInput,
	output: MediaSourceOutput,
	name: "Collect Movary export",
	run: (input) =>
		collectMediaCsv(
			"movary",
			input,
			(text) =>
				adaptMovaryExports({
					importedAt: input.importedAt,
					watchlistCsv: input.fileIndex === 2 ? text : "title,tmdb_id",
					historyCsv: input.fileIndex === 0 ? text : "title,tmdb_id,watched_at",
					ratingsCsv: input.fileIndex === 1 ? text : "title,tmdb_id,user_rating",
				}),
			["historyUploadToken", "ratingsUploadToken", "watchlistUploadToken"][input.fileIndex],
		).pipe(Effect.map((output) => ({ output }))),
});
