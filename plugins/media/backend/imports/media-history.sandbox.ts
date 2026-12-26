import { readArtifactRange } from "@ryot-io/plugin-backend-sdk/filesystem";
import { defineOperation, reject } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../shared/messages.generated";
import { collectMediaJson } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { IMPORT_EVENT_WINDOW } from "./helpers";
import { adaptMediaHistoryBatch } from "./media-history";

const requireHistoryFile = Effect.fnUntraced(function* () {
	const start = yield* readArtifactRange(0, 1024, "uploadToken");
	if (new TextDecoder().decode(start.bytes).trimStart().startsWith("{")) {
		return yield* reject(catalogMessage("import-failure.not-media-history"));
	}
	return undefined;
});

export default defineOperation({
	input: MediaSourceInput,
	output: MediaSourceOutput,
	slug: "import.media-history",
	name: "Collect Media history JSON",
	run: (input) =>
		(input.header ? Effect.void : requireHistoryFile()).pipe(
			Effect.andThen(
				collectMediaJson("media-history", input, (rows, eventOffset) =>
					adaptMediaHistoryBatch(rows, eventOffset, IMPORT_EVENT_WINDOW),
				),
			),
			Effect.map((output) => ({ output })),
		),
});
