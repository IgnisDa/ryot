import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineActivity, defineManifest } from "@ryot-app/plugin-backend-sdk/workflow";

import { collectMediaJson } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { IMPORT_EVENT_WINDOW } from "./helpers";
import { adaptMediaHistoryBatch } from "./media-history";

export const manifest = defineManifest({
	kind: "script",
	activity: true,
	slug: "import.media-history",
	name: "Collect Media history JSON",
});
export default defineActivity({
	manifest,
	input: MediaSourceInput,
	output: MediaSourceOutput,
	run: (input) =>
		collectMediaJson("media-history", input, (rows, eventOffset) =>
			adaptMediaHistoryBatch(rows, eventOffset, IMPORT_EVENT_WINDOW),
		).pipe(Effect.map((output) => ({ output }))),
});
