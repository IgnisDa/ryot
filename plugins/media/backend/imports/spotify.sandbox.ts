import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Effect } from "@ryot-app/plugin-kit/effect";

import {
	collectMediaJson,
	normalizeMediaRecords,
	readRecordWindow,
	sourceOutput,
	writeSortedRecords,
} from "./collection";
import {
	MediaNormalizedSourceRecord,
	MediaSourceInput,
	MediaSourceOutput,
} from "./collection-schemas";
import { adaptSpotifyStreamingHistory } from "./spotify";

export default defineOperation({
	slug: "import.spotify",
	input: MediaSourceInput,
	output: MediaSourceOutput,
	name: "Collect Spotify history",
	run: (input) =>
		Effect.gen(function* () {
			if (input.action !== "normalize") {
				return yield* collectMediaJson(
					"spotify",
					input,
					() => ({ failures: [], entityGroups: [] }),
					"uploadToken",
					(raw, itemIndex) => {
						const result = adaptSpotifyStreamingHistory([
							{ rows: [raw], name: input.entry?.name ?? "history.json" },
						]);
						return normalizeMediaRecords(result, itemIndex, "spotify");
					},
				);
			}
			const window = yield* readRecordWindow(MediaNormalizedSourceRecord, input, Effect.succeed);
			return yield* sourceOutput({
				...(yield* writeSortedRecords(window.records)),
				done: window.done,
				header: input.header,
				offset: window.offset,
				itemIndex: window.itemIndex,
			});
		}).pipe(Effect.map((output) => ({ output }))),
});
