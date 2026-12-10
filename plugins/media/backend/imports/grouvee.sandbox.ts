import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { collectMediaCsv } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { adaptGrouveeCsv, GROUVEE_COLUMNS } from "./grouvee";
import { IMPORT_EVENT_WINDOW, missingCsvColumns } from "./helpers";

export default defineOperation({
	slug: "import.grouvee",
	input: MediaSourceInput,
	output: MediaSourceOutput,
	name: "Parse Grouvee import",
	run: (input) =>
		collectMediaCsv(
			"grouvee",
			input,
			(text, eventOffset) =>
				adaptGrouveeCsv(text, input.importedAt, eventOffset, IMPORT_EVENT_WINDOW),
			missingCsvColumns(GROUVEE_COLUMNS),
		).pipe(Effect.map((output) => ({ output }))),
});
