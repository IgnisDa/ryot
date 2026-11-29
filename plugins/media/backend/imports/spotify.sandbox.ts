import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { importRecordReader, writeImportCapture } from "@ryot-app/plugin-backend-sdk/imports";
import { defineActivity, defineManifest } from "@ryot-app/plugin-backend-sdk/workflow";

import {
	collectMediaJson,
	compareMediaRecords,
	normalizeMediaRecords,
	serializeMediaRecords,
	sourceOutput,
	WINDOW_BYTES,
} from "./collection";
import {
	MediaNormalizedSourceRecord,
	MediaSourceInput,
	MediaSourceOutput,
	type MediaSourceRecord,
} from "./collection-schemas";
import { adaptSpotifyStreamingHistory } from "./spotify";

export const manifest = defineManifest({
	kind: "script",
	activity: true,
	slug: "import.spotify",
	name: "Collect Spotify history",
});
export default defineActivity({
	manifest,
	input: MediaSourceInput,
	output: MediaSourceOutput,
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
			const read = importRecordReader(MediaNormalizedSourceRecord, WINDOW_BYTES);
			let offset = input.offset;
			let itemIndex = input.itemIndex;
			let done = false;
			const records: MediaSourceRecord[] = [];
			let bytes = 0;
			for (let count = 0; count < 100; count++) {
				const next = yield* read("records", offset);
				if (!next) {
					done = true;
					break;
				}
				offset = next.next;
				itemIndex++;
				const record = next.record;
				records.push(record);
				bytes += new TextEncoder().encode(yield* serializeMediaRecords([record])).length;
				if (bytes >= WINDOW_BYTES) {
					break;
				}
			}
			return yield* sourceOutput({
				...(yield* writeImportCapture([
					{
						name: "records.jsonl",
						contents: yield* serializeMediaRecords(records.sort(compareMediaRecords)),
					},
				])),
				done,
				offset,
				itemIndex,
				header: input.header,
			});
		}).pipe(Effect.map((output) => ({ output }))),
});
