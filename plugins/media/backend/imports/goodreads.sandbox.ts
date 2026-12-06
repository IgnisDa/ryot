import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Effect } from "@ryot-app/plugin-kit/effect";

import { collectMediaCsv } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { adaptGoodreadsCsv, GOODREADS_COLUMNS } from "./goodreads";
import { IMPORT_EVENT_WINDOW, missingCsvColumns } from "./helpers";

export default defineOperation({
	input: MediaSourceInput,
	slug: "import.goodreads",
	output: MediaSourceOutput,
	name: "Parse Goodreads import",
	run: (input) =>
		collectMediaCsv(
			"goodreads",
			input,
			(text, eventOffset) =>
				adaptGoodreadsCsv(text, input.importedAt, eventOffset, IMPORT_EVENT_WINDOW),
			missingCsvColumns(GOODREADS_COLUMNS),
		).pipe(Effect.map((output) => ({ output }))),
});
