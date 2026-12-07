import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";

import { collectMediaCsv } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { missingCsvColumns } from "./helpers";
import { adaptIgdbCsv, IGDB_COLUMNS } from "./igdb";

export default defineOperation({
	slug: "import.igdb",
	input: MediaSourceInput,
	name: "Parse IGDB import",
	output: MediaSourceOutput,
	run: (input) =>
		Schema.decodeUnknownEffect(Schema.String)(input.settings["collection"]).pipe(
			Effect.orDie,
			Effect.flatMap((collection) =>
				collectMediaCsv(
					"igdb",
					input,
					(text) => adaptIgdbCsv(text, { collection }),
					missingCsvColumns(IGDB_COLUMNS),
				),
			),
			Effect.map((output) => ({ output })),
		),
});
