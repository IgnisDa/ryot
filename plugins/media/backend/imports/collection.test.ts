import { afterEach, expect } from "bun:test";

import { writeImportCapture } from "@ryot-io/plugin-backend-sdk/imports";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { mediaEventOperationId } from "../../shared/media-history";
import anilist from "./anilist.sandbox";
import {
	compareMediaRecords,
	mergeMediaRecords,
	normalizeMediaRecords,
	serializeMediaRecords,
} from "./collection";
import type { MediaSourceRecord } from "./collection-schemas";
import imdb from "./imdb.sandbox";
import {
	mediaFilesystem,
	mediaStageInput,
	readBatchHost,
	resetMediaFilesystem,
} from "./ingestion.test-support";
import reader from "./read-batch.sandbox";
import { MediaImportAdapterBatch } from "./schemas";

const encoder = new TextEncoder();
afterEach(resetMediaFilesystem);
const makeRecord = (itemIndex: number): MediaSourceRecord => ({
	itemIndex,
	key: "show",
	eventIndex: 0,
	operationId: mediaEventOperationId(itemIndex, 0),
	group: {
		itemIndex,
		collectionMemberships: [],
		entityRef: {
			externalId: "1",
			kind: "resolved",
			sourceLabel: "Show",
			entitySchemaSlug: "show",
			providerSlug: "show.tmdb",
		},
		events: [
			{
				eventSchemaSlug: "progress",
				properties: { text: "x".repeat(9000) },
				operationId: mediaEventOperationId(itemIndex, 0),
				occurredAt: itemIndex % 2 ? "2026-01-01T02:00:00+02:00" : "2026-01-01T00:00:00Z",
			},
		],
	},
});
it("keeps source baselines linked and repeated items independent across pages", () => {
	const group = makeRecord(0).group;
	assert(group);
	const occurredAt = "2026-01-01T00:00:00.000Z";
	const records = normalizeMediaRecords(
		{
			failures: [],
			entityGroups: [
				{
					...group,
					events: [
						{
							occurredAt,
							eventSchemaSlug: "progress",
							properties: { dateUnknown: true, position: { position: 12.5, unit: "chapters" } },
						},
						{ occurredAt, eventSchemaSlug: "complete", properties: { sourceRun: "baseline" } },
						{
							occurredAt,
							eventSchemaSlug: "item-complete",
							properties: { position: { position: 12.5, unit: "chapters" } },
						},
						{
							occurredAt,
							eventSchemaSlug: "item-complete",
							properties: { position: { position: 12.5, unit: "chapters" } },
						},
					],
				},
			],
		},
		27,
		"anilist",
		64,
	);
	expect(
		records.flatMap(
			(record) => record.group?.events.map((event) => event.properties["sourceRun"]) ?? [],
		),
	).toEqual(['[27,"baseline"]', '[27,"baseline"]', "[27,66]", "[27,67]"]);
});
it.live(
	"frames quoted CSV and UTF-8 across bounded windows without rereading source bytes",
	() =>
		Effect.gen(function* () {
			const rows = Array.from(
				{ length: 90 },
				(_, index) =>
					`tt${index},"Title ${index} ${"é".repeat(3000)}\nwith a quoted ""line""",movie`,
			);
			const fs = mediaFilesystem({
				uploadToken: encoder.encode(`Const,Title,Title Type\n${rows.join("\n")}`),
			});
			const input = mediaStageInput();
			const records: MediaSourceRecord[] = [];
			let calls = 0;
			for (;;) {
				const { output: result } = yield* imdb.run(input);
				calls++;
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
			expect(calls).toBeGreaterThan(1);
			expect(records).toHaveLength(90);
			expect(records.map((record) => record.itemIndex).sort((a, b) => a - b)).toEqual(
				Array.from({ length: 90 }, (_, index) => index),
			);
			expect(records[0]?.group?.entityRef.sourceLabel).toContain('with a quoted "line"');
			const reads = fs.reads.filter((read) => read.key === "uploadToken");
			for (let index = 1; index < reads.length; index++) {
				expect(reads[index]?.offset).toBe(
					(reads[index - 1]?.offset ?? 0) + (reads[index - 1]?.length ?? 0),
				);
			}
		}),
	testTimeout,
);
it.live(
	"merges multiple capture windows with chronological and original equal-time ordering",
	() =>
		Effect.gen(function* () {
			const left = Array.from({ length: 40 }, (_, index) => makeRecord(index * 2));
			const right = Array.from({ length: 40 }, (_, index) => makeRecord(index * 2 + 1));
			const fs = mediaFilesystem({
				left: encoder.encode(yield* serializeMediaRecords(left)),
				right: encoder.encode(yield* serializeMediaRecords(right)),
			});
			let leftOffset = 0;
			let rightOffset = 0;
			let pages = 0;
			const records: MediaSourceRecord[] = [];
			for (;;) {
				const result = yield* mergeMediaRecords(
					mediaStageInput({
						leftOffset,
						rightOffset,
						action: "merge",
						leftFinal: true,
						rightFinal: true,
						ingestionArtifacts: { runId: "run", captures: { left: "left", right: "right" } },
					}),
				);
				records.push(...(yield* fs.records()));
				pages++;
				leftOffset = result.leftOffset;
				rightOffset = result.rightOffset;
				if (result.leftDone && result.rightDone) {
					break;
				}
			}
			expect(pages).toBeGreaterThan(1);
			expect(records.map((item) => item.itemIndex)).toEqual(
				Array.from({ length: 80 }, (_, index) => index),
			);
			expect(records.slice().sort(compareMediaRecords)).toEqual(records);
		}),
	testTimeout,
);
it.live(
	"captures AniList metadata after the arrays and uses it during bounded normalization",
	() =>
		Effect.gen(function* () {
			const fs = mediaFilesystem({
				uploadToken: encoder.encode(
					yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
						user: { custom_lists: { anime: ["Late metadata"] } },
						lists: [
							{
								id: 1,
								score: 0,
								progress: 0,
								series_id: 42,
								series_type: 0,
								progress_volume: 0,
								status: "PLANNING",
								custom_lists: "[0]",
							},
						],
					}),
				),
			});
			const { output: result } = yield* anilist.run(
				mediaStageInput({ settings: { timezone: "UTC" } }),
			);
			expect(result.done).toBe(true);
			const raw = (yield* fs.records()).sort(compareMediaRecords);
			fs.files.set("records", encoder.encode(yield* serializeMediaRecords(raw)));
			yield* anilist.run(
				mediaStageInput({
					action: "normalize",
					settings: { timezone: "UTC" },
					ingestionArtifacts: { runId: "run", captures: { records: "records" } },
				}),
			);
			fs.files.set("records", fs.scratch.get("records.jsonl") ?? new Uint8Array());
			const { output: prepared } = yield* reader.run(
				{
					offset: 0,
					itemIndex: 0,
					openDay: null,
					lastPage: true,
					dedupKey: null,
					integration: false,
					ingestionArtifacts: { runId: "run", captures: { records: "records" } },
				},
				readBatchHost,
			);
			const captured = yield* Schema.decodeEffect(Schema.fromJsonString(MediaImportAdapterBatch))(
				new TextDecoder().decode(fs.scratch.get("batch.json")),
			);
			expect(captured.entityGroups[0]).toMatchObject({
				collectionMemberships: [{ collectionName: "Late metadata" }],
				events: [
					{
						eventSchemaSlug: "backlog",
						attribution: { sourceIdentifier: "42", recordId: '["media-source",0]' },
					},
				],
			});
			expect(prepared.batch.entityGroups[0]?.collectionMemberships).toEqual([
				{ collectionName: "Late metadata" },
			]);
		}),
	testTimeout,
);
it.live(
	"gives every record of an oversized source row its own failure identity",
	() =>
		Effect.gen(function* () {
			const records = normalizeMediaRecords(
				{
					failures: [],
					entityGroups: [
						{
							itemIndex: 0,
							collectionMemberships: [{ collectionName: "Pinned" }],
							events: ["complete", "review"].map((eventSchemaSlug) => ({
								properties: {},
								eventSchemaSlug,
								occurredAt: "2026-01-01T00:00:00Z",
							})),
							entityRef: {
								kind: "unresolved",
								identifierType: "imdb",
								sourceLabel: "Oversized",
								entitySchemaSlug: "movie",
								identifierValue: "tt".repeat(600),
							},
						},
					],
				},
				7,
				"imdb",
			);
			const fs = mediaFilesystem({
				records: encoder.encode(yield* serializeMediaRecords(records)),
			});
			yield* reader.run(
				{
					offset: 0,
					itemIndex: 0,
					openDay: null,
					lastPage: true,
					dedupKey: null,
					integration: false,
					ingestionArtifacts: { runId: "run", captures: { records: "records" } },
				},
				readBatchHost,
			);
			const batch = yield* Schema.decodeEffect(Schema.fromJsonString(MediaImportAdapterBatch))(
				new TextDecoder().decode(fs.scratch.get("batch.json")),
			);
			expect(batch.failures.map(({ operationId }) => operationId).sort()).toEqual([
				'["media-event",7,0]',
				'["media-event",7,1]',
				'["media-membership",7,"Pinned"]',
			]);
		}),
	testTimeout,
);
it.live(
	"rejects capture and scratch overflow before publishing any files",
	() =>
		Effect.gen(function* () {
			const fs = mediaFilesystem({});
			expect(
				(yield* writeImportCapture([
					{ name: "large", contents: new Uint8Array(4 * 1024 * 1024 + 1) },
				]).pipe(Effect.exit))._tag,
			).toBe("Failure");
			expect(
				(yield* writeImportCapture([
					{ name: "left", contents: new Uint8Array(3 * 1024 * 1024) },
					{ name: "right", contents: new Uint8Array(3 * 1024 * 1024) },
				]).pipe(Effect.exit))._tag,
			).toBe("Failure");
			expect(fs.scratch.size).toBe(0);
		}),
	testTimeout,
);
