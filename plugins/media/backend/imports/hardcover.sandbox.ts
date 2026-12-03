import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import { collectMediaCsv } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { adaptHardcoverCsv } from "./hardcover";

export default defineOperation({
	input: MediaSourceInput,
	slug: "import.hardcover",
	output: MediaSourceOutput,
	name: "Parse Hardcover import",
	run: (input) =>
		collectMediaCsv("hardcover", input, (text) => adaptHardcoverCsv(text, input.importedAt)).pipe(
			Effect.map((output) => ({ output })),
		),
});
