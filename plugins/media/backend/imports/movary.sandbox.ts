import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { collectMediaCsv } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { adaptMovaryExports, missingMovaryColumns } from "./movary";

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
			missingMovaryColumns(input.fileIndex),
			["historyUploadToken", "ratingsUploadToken", "watchlistUploadToken"][input.fileIndex],
		).pipe(Effect.map((output) => ({ output }))),
});
