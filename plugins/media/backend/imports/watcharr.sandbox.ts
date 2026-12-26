import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { collectMediaJson } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { IMPORT_EVENT_WINDOW } from "./helpers";
import { adaptWatcharrExportBatch } from "./watcharr";

export default defineOperation({
	slug: "import.watcharr",
	input: MediaSourceInput,
	output: MediaSourceOutput,
	name: "Collect Watcharr export",
	run: (input) =>
		collectMediaJson("watcharr", input, (rows, eventOffset) =>
			adaptWatcharrExportBatch(
				rows,
				0,
				rows.length,
				input.importedAt,
				eventOffset,
				IMPORT_EVENT_WINDOW,
			),
		).pipe(Effect.map((output) => ({ output }))),
});
