import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import { collectMediaCsv } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { adaptImdbCsv } from "./imdb";

export default defineOperation({
	slug: "import.imdb",
	input: MediaSourceInput,
	name: "Parse IMDb import",
	output: MediaSourceOutput,
	run: (input) =>
		collectMediaCsv("imdb", input, (text) => adaptImdbCsv(text, input.importedAt)).pipe(
			Effect.map((output) => ({ output })),
		),
});
