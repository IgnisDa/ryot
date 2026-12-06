import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Effect } from "@ryot-app/plugin-kit/effect";

import { collectMediaCsv } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { adaptHardcoverCsv, HARDCOVER_COLUMNS } from "./hardcover";
import { missingCsvColumns } from "./helpers";

export default defineOperation({
	input: MediaSourceInput,
	slug: "import.hardcover",
	output: MediaSourceOutput,
	name: "Parse Hardcover import",
	run: (input) =>
		collectMediaCsv(
			"hardcover",
			input,
			(text) => adaptHardcoverCsv(text, input.importedAt),
			missingCsvColumns(HARDCOVER_COLUMNS),
		).pipe(Effect.map((output) => ({ output }))),
});
