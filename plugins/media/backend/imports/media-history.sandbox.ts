import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import { collectMediaJson } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { IMPORT_EVENT_WINDOW } from "./helpers";
import { adaptMediaHistoryBatch } from "./media-history";

export default defineOperation({
	input: MediaSourceInput,
	output: MediaSourceOutput,
	slug: "import.media-history",
	name: "Collect Media history JSON",
	run: (input) =>
		collectMediaJson("media-history", input, (rows, eventOffset) =>
			adaptMediaHistoryBatch(rows, eventOffset, IMPORT_EVENT_WINDOW),
		).pipe(Effect.map((output) => ({ output }))),
});
