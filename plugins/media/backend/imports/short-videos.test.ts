import { afterEach, expect } from "bun:test";

import { genericImportChunkSchema } from "@ryot-io/plugin-backend-sdk/imports";
import { makeWorkflowReplayHost } from "@ryot-io/plugin-backend-sdk/testing";
import { defineWorkflow } from "@ryot-io/plugin-backend-sdk/workflow";
import type { WorkflowReplayJournalEntry } from "@ryot-io/plugin-backend-sdk/workflow/protocol";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { createMediaImportChunk } from "./chunks";
import { compareMediaRecords, normalizeMediaRecords, serializeMediaRecords } from "./collection";
import { mediaFilesystem, readBatchHost, resetMediaFilesystem } from "./ingestion.test-support";
import reader from "./read-batch.sandbox";
import { unrecordedShortVideos } from "./recorded-short-videos";
import {
	type ImportedShortVideos,
	type MediaImportShortVideos,
	VideoFormatLookupInput,
} from "./schemas";
import { countShortVideos } from "./title-lookups";

afterEach(resetMediaFilesystem);

const day = (
	calendarDate: string,
	count: number,
	externalIds?: readonly string[],
	time = "10:00",
): ImportedShortVideos => ({
	count,
	calendarDate,
	app: "YouTube",
	occurredAt: `${calendarDate}T${time}:00.000Z`,
	...(externalIds && { unsorted: { externalIds, providerSlug: "video.youtube" } }),
});
const ids = (prefix: string, count: number) =>
	Array.from({ length: count }, (_, index) => `${prefix}${index}`);

const read = (
	offset: number,
	page: { lastPage: boolean; openDay: null | MediaImportShortVideos },
) =>
	reader.run(
		{
			...page,
			offset,
			itemIndex: 0,
			dedupKey: null,
			integration: false,
			ingestionArtifacts: { runId: "run", captures: { records: "records" } },
		},
		readBatchHost,
	);

const captured = (days: readonly ImportedShortVideos[]) =>
	serializeMediaRecords(
		days
			.flatMap((shortVideos, index) =>
				normalizeMediaRecords(
					{ failures: [], entityGroups: [], shortVideos: [shortVideos] },
					index,
					"youtube",
				),
			)
			.sort(compareMediaRecords),
	).pipe(Effect.map((records) => new TextEncoder().encode(records)));

const summary = ({ unsorted, occurredAt, calendarDate }: MediaImportShortVideos) => [
	calendarDate,
	unsorted?.externalIds.length,
	occurredAt,
];

it.live(
	"reads a day's videos as one count and never splits a day between batches",
	() =>
		Effect.gen(function* () {
			const records = yield* captured([
				...ids("a", 150).map((id) => day("2026-01-01", 0, [id])),
				day("2026-01-01", 0, ["a0"], "22:00"),
				...ids("b", 120).map((id) => day("2026-01-02", 0, [id])),
				day("2026-01-03", 0, ["c0"]),
			]);
			const fs = mediaFilesystem({ records });
			const first = (yield* read(0, { openDay: null, lastPage: true })).output;
			expect(first.done).toBe(false);
			expect(first.batch.shortVideos.map(summary)).toEqual([
				["2026-01-01", 150, "2026-01-01T22:00:00.000Z"],
				["2026-01-02", 120, "2026-01-02T10:00:00.000Z"],
			]);
			const second = (yield* read(first.offset, { lastPage: true, openDay: first.openDay })).output;
			expect(second.done).toBe(true);
			expect(second.batch.shortVideos.map(summary)).toEqual([
				["2026-01-03", 1, "2026-01-03T10:00:00.000Z"],
			]);
			expect(fs.scratch.has("batch.json")).toBe(true);
		}),
	testTimeout,
);

it.live(
	"counts a day whose videos continue on the next captured page once, with all of them",
	() =>
		Effect.gen(function* () {
			mediaFilesystem({
				records: yield* captured([
					day("2026-01-01", 0, ["a0"]),
					...ids("b", 3).map((id) => day("2026-01-02", 0, [id])),
				]),
			});
			const first = (yield* read(0, { openDay: null, lastPage: false })).output;
			expect(first.done).toBe(true);
			expect(first.batch.shortVideos.map(summary)).toEqual([
				["2026-01-01", 1, "2026-01-01T10:00:00.000Z"],
			]);
			mediaFilesystem({ records: yield* captured([day("2026-01-02", 0, ["b3"], "23:00")]) });
			const second = (yield* read(0, { lastPage: true, openDay: first.openDay })).output;
			expect(second.batch.shortVideos.map(summary)).toEqual([
				["2026-01-02", 4, "2026-01-02T23:00:00.000Z"],
			]);
			expect(second.openDay).toBeNull();
		}),
	testTimeout,
);

const ShortVideoDays = Schema.Array(
	Schema.Struct({ count: Schema.Int, calendarDate: Schema.String }),
);

it.live(
	"adds the Shorts found among a day's videos to its count, in lookups a script can make",
	() =>
		Effect.gen(function* () {
			const workflow = defineWorkflow({
				output: ShortVideoDays,
				input: Schema.Struct({}),
				slug: "test.short-videos",
				name: "Short videos test",
				run: (_input, step) =>
					Effect.gen(function* () {
						return {
							output: yield* countShortVideos(step, 0, [
								{ ...day("2026-01-01", 2), itemIndex: 0 },
								{ ...day("2026-01-02", 0, ids("a", 45)), itemIndex: 1 },
								{ ...day("2026-01-03", 0, ["a0", "b0"]), itemIndex: 2 },
							]),
						};
					}),
			});
			const journal: WorkflowReplayJournalEntry[] = [];
			const asked: number[] = [];
			for (;;) {
				const envelope = yield* workflow.run({}, makeWorkflowReplayHost(journal), {
					metadata: {},
					sandboxScriptId: "short-videos-test",
				});
				if (envelope.state !== "pending") {
					assert(envelope.state === "completed");
					expect(envelope.output).toMatchObject([
						{ count: 2, calendarDate: "2026-01-01" },
						{ count: 2, calendarDate: "2026-01-02" },
						{ count: 1, calendarDate: "2026-01-03" },
					]);
					break;
				}
				const request = envelope.requests[journal.length];
				assert(request?.kind === "activity");
				const { externalIds } = yield* Schema.decodeUnknownEffect(VideoFormatLookupInput)(
					request.args.input,
				);
				asked.push(externalIds.length);
				journal.push({
					request,
					value: {
						formats: externalIds.map((id) => [
							id,
							{ duration: 30, isShort: id === "a0" || id === "a44" },
						]),
					},
				});
			}
			expect(asked).toEqual([40, 6]);
		}),
	testTimeout,
);

it.live(
	"adds only what a day is missing and leaves alone the days that already have as many",
	() =>
		Effect.gen(function* () {
			const days = yield* unrecordedShortVideos(
				[
					{ ...day("2026-01-01", 12), itemIndex: 0 },
					{ ...day("2026-01-02", 5), itemIndex: 1 },
					{ ...day("2026-01-03", 4), itemIndex: 2 },
					{ ...day("2026-01-04", 0), itemIndex: 3 },
				],
				{
					executeRyotql: () =>
						Effect.succeed({
							data: {
								days: {
									type: "aggregate",
									pageInfo: { limit: 50, hasMore: false, nextCursor: null },
									items: [
										{ count: 30, app: "TikTok", date: "2026-01-03" },
										{ count: 7, app: "YouTube", date: "2026-01-02" },
										{ count: 9, app: "YouTube", date: "2026-01-01" },
									],
								},
							},
						}),
				},
			);
			const { items } = yield* Schema.decodeEffect(genericImportChunkSchema)(
				createMediaImportChunk({
					failures: [],
					entityGroups: [],
					shortVideos: days,
					recordedCopies: [],
					populationResults: [],
				}),
			);
			expect(
				items.map(({ events, subjectEntityAlias }) => [
					subjectEntityAlias,
					events.map(({ properties, entityAlias }) => [entityAlias, properties]),
				]),
			).toEqual([
				[
					"media-library",
					[["media-library", { count: 3, app: "YouTube", calendarDate: "2026-01-01" }]],
				],
				[
					"media-library",
					[["media-library", { count: 4, app: "YouTube", calendarDate: "2026-01-03" }]],
				],
			]);
		}),
	testTimeout,
);
