import { afterEach, expect } from "bun:test";

import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { compareMediaRecords, serializeMediaRecords } from "./collection";
import type { MediaSourceRecord } from "./collection-schemas";
import {
	mediaFilesystem,
	mediaStageInput,
	readBatchHost,
	resetMediaFilesystem,
} from "./ingestion.test-support";
import type { MediaReadBatchOutput } from "./process";
import reader from "./read-batch.sandbox";
import spotify from "./spotify.sandbox";

afterEach(resetMediaFilesystem);
const row = (index: number) => ({
	ms_played: 60000,
	reason_end: "trackdone",
	padding: "x".repeat(12000),
	master_metadata_track_name: "A",
	spotify_track_uri: "spotify:track:a",
	ts: `2026-01-01T00:${String(index).padStart(2, "0")}:00Z`,
});
it.live(
	"preserves independent records across files, windows, and application batches",
	() =>
		Effect.gen(function* () {
			const rows = Array.from({ length: 40 }, (_, index) => row(index));
			const encoder = new TextEncoder();
			const fs = mediaFilesystem({
				uploadToken: encoder.encode(
					yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(rows),
				),
			});
			const records: MediaSourceRecord[] = [];
			for (let file = 0; file < 2; file++) {
				if (file) {
					fs.files.set(
						"uploadToken",
						encoder.encode(
							yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))([row(20), row(39)]),
						),
					);
				}
				const input = mediaStageInput({ itemIndex: file ? 40 : 0 });
				for (;;) {
					const { output: result } = yield* spotify.run(input);
					records.push(...(yield* fs.records()));
					if (result.done) {
						break;
					}
					if (result.carryFile) {
						fs.files.set("carry", fs.scratch.get(result.carryFile) ?? new Uint8Array());
					}
					Object.assign(input, {
						offset: result.offset,
						header: result.header,
						itemIndex: result.itemIndex,
						...(result.carryFile
							? { ingestionArtifacts: { runId: "run", captures: { carry: "carry" } } }
							: {}),
					});
				}
			}
			fs.files.set(
				"records",
				encoder.encode(yield* serializeMediaRecords(records.sort(compareMediaRecords))),
			);
			let offset = 0;
			let itemIndex = 0;
			let dedupKey: null | string = null;
			const events = [];
			for (;;) {
				const { output: batch }: { output: typeof MediaReadBatchOutput.Type } = yield* reader.run(
					{
						offset,
						dedupKey,
						itemIndex,
						integration: false,
						ingestionArtifacts: { runId: "run", captures: { records: "records" } },
					},
					readBatchHost,
				);
				events.push(...batch.batch.entityGroups.flatMap((group) => group.events));
				expect(batch.batch.entityGroups.every((group) => group.events.length <= 6)).toBe(true);
				({ offset, dedupKey, itemIndex } = batch);
				if (batch.done) {
					break;
				}
			}
			expect(events).toHaveLength(42);
			expect(events.map((event) => event.occurredAt)).toEqual(
				[...rows, row(20), row(39)].map((play) => play.ts.replace("Z", ".000Z")).sort(),
			);
			expect(new Set(events.map((event) => event.operationId)).size).toBe(42);
			expect(
				new Set(
					records.flatMap(
						(record) => record.group?.events.map((event) => event.properties["sourceRun"]) ?? [],
					),
				).size,
			).toBe(42);
			expect(
				fs.reads.filter((read) => read.key === "uploadToken" && read.offset > 0).length,
			).toBeGreaterThan(0);
		}),
	testTimeout,
);
