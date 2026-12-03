import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import { collectMediaCsv } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { adaptGrouveeCsv } from "./grouvee";
import { IMPORT_EVENT_WINDOW } from "./helpers";

export default defineOperation({
	slug: "import.grouvee",
	input: MediaSourceInput,
	output: MediaSourceOutput,
	name: "Parse Grouvee import",
	run: (input) =>
		collectMediaCsv("grouvee", input, (text, eventOffset) =>
			adaptGrouveeCsv(text, input.importedAt, eventOffset, IMPORT_EVENT_WINDOW),
		).pipe(Effect.map((output) => ({ output }))),
});
