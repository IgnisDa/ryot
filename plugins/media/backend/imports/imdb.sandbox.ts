import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Effect } from "@ryot-app/plugin-kit/effect";

import { collectMediaCsv } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { missingCsvColumns } from "./helpers";
import { adaptImdbCsv, IMDB_COLUMNS } from "./imdb";

export default defineOperation({
	slug: "import.imdb",
	input: MediaSourceInput,
	name: "Parse IMDb import",
	output: MediaSourceOutput,
	run: (input) =>
		collectMediaCsv(
			"imdb",
			input,
			(text) => adaptImdbCsv(text, input.importedAt),
			missingCsvColumns(IMDB_COLUMNS),
		).pipe(Effect.map((output) => ({ output }))),
});
