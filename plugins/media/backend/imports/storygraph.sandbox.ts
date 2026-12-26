import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { collectMediaCsv } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { IMPORT_EVENT_WINDOW, missingCsvColumns } from "./helpers";
import { adaptStorygraphCsv, STORYGRAPH_COLUMNS } from "./storygraph";

export default defineOperation({
	input: MediaSourceInput,
	slug: "import.storygraph",
	output: MediaSourceOutput,
	name: "Parse StoryGraph import",
	run: (input) =>
		collectMediaCsv(
			"storygraph",
			input,
			(text, eventOffset) =>
				adaptStorygraphCsv(text, input.importedAt, eventOffset, IMPORT_EVENT_WINDOW),
			missingCsvColumns(STORYGRAPH_COLUMNS),
		).pipe(Effect.map((output) => ({ output }))),
});
