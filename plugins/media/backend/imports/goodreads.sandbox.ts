import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Effect } from "@ryot-app/plugin-kit/effect";

import { collectMediaCsv } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { adaptGoodreadsCsv } from "./goodreads";
import { IMPORT_EVENT_WINDOW } from "./helpers";

export default defineOperation({
	input: MediaSourceInput,
	slug: "import.goodreads",
	output: MediaSourceOutput,
	name: "Parse Goodreads import",
	run: (input) =>
		collectMediaCsv("goodreads", input, (text, eventOffset) =>
			adaptGoodreadsCsv(text, input.importedAt, eventOffset, IMPORT_EVENT_WINDOW),
		).pipe(Effect.map((output) => ({ output }))),
});
