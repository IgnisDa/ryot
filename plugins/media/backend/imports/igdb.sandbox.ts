import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import { collectMediaCsv } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { adaptIgdbCsv } from "./igdb";

export default defineOperation({
	slug: "import.igdb",
	input: MediaSourceInput,
	name: "Parse IGDB import",
	output: MediaSourceOutput,
	run: (input) =>
		Schema.decodeUnknownEffect(Schema.String)(input.settings["collection"]).pipe(
			Effect.orDie,
			Effect.flatMap((collection) =>
				collectMediaCsv("igdb", input, (text) => adaptIgdbCsv(text, { collection })),
			),
			Effect.map((output) => ({ output })),
		),
});
