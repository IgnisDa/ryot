import { expect } from "bun:test";

import type { LogEntry } from "@ryot-io/plugin-backend-sdk/core";
import { defineSandboxTestHost } from "@ryot-io/plugin-backend-sdk/testing";
import { DateTime, Effect } from "@ryot-io/plugin-kit/effect";
import type { JsonValue } from "@ryot-io/plugin-kit/schema";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import {
	eventRecord,
	hostSuccess,
	integrationRecord,
	ryotqlRows,
} from "../../tests/backend/automations/automation-test-utils";
import { ryotqlDocumentNodes } from "../../tests/ryotql-test-utils";
import { createMediaImportChunk } from "./chunks";
import { admitIntegrationProgress } from "./integration-progress";
import type { MediaImportWriteChunkInput } from "./schemas";
import definition from "./write-chunks.sandbox";

const { manifest } = definition;
const integrationSourceKey = "connection";

const input = (
	properties: Readonly<Record<string, JsonValue>> = { progressPercent: 50, consumedOn: ["Plex"] },
	event: Partial<MediaImportWriteChunkInput["entityGroups"][number]["events"][number]> = {},
	entity: { providerSlug: string; entitySchemaSlug: string } = {
		entitySchemaSlug: "movie",
		providerSlug: "movie.tmdb",
	},
): MediaImportWriteChunkInput => ({
	failures: [],
	shortVideos: [],
	recordedCopies: [],
	integration: { importRunId: "run-1", integrationId: "integration-1" },
	populationResults: [{ index: 0, entityId: "movie-1", status: "completed" }],
	entityGroups: [
		{
			itemIndex: 7,
			collectionMemberships: [],
			entityRef: { kind: "resolved", externalId: "42", sourceLabel: "Movie", ...entity },
			events: [
				{
					properties,
					operationId: "event-1",
					eventSchemaSlug: "progress",
					occurredAt: "2026-01-01T00:00:00.000Z",
					...event,
				},
			],
		},
	],
});

const repeatEvents = (batch: MediaImportWriteChunkInput) => ({
	...batch,
	entityGroups: batch.entityGroups.map((group) =>
		Object.assign({}, group, { events: [...group.events, ...group.events] }),
	),
});

const manga = { entitySchemaSlug: "manga", providerSlug: "manga.anilist" };

const createHost = (
	options: {
		name?: string;
		minimum?: number;
		maximum?: number;
		provider?: string;
		threshold?: JsonValue;
		events?: ReturnType<typeof eventRecord>[];
	} = {},
) => {
	const calls: string[] = [];
	const queries: JsonValue[] = [];
	const logs: LogEntry[] = [];
	const host = defineSandboxTestHost(manifest, {
		log: (entries) => {
			logs.push(...entries);
			return hostSuccess(null);
		},
		getPluginConfig: () => {
			calls.push("config");
			return hostSuccess({ progressUpdateThresholdHours: options.threshold ?? 2 });
		},
		executeRyotql: (query) => {
			calls.push("query");
			queries.push(bindTestRequest(query));
			return hostSuccess(ryotqlRows("events", options.events ?? []));
		},
		getCurrentIntegration: () => {
			calls.push("integration");
			return hostSuccess(
				integrationRecord({
					name: options.name ?? null,
					sourceKey: integrationSourceKey,
					minimumProgress: options.minimum ?? 0,
					maximumProgress: options.maximum ?? 100,
					provider: options.provider ?? "plex_sink",
					lot: options.provider === "streaming_websites" ? "browser" : "sink",
				}),
			);
		},
	});
	return { host, logs, calls, queries };
};

it.live(
	"leaves ordinary imports and reviews untouched without admission calls",
	() =>
		Effect.gen(function* () {
			const { host, logs, calls } = createHost();
			const ordinary = { ...input(), integration: undefined };
			expect(yield* admitIntegrationProgress(ordinary, host)).toEqual(ordinary);
			const nonProgress = input({}, { eventSchemaSlug: "review" });
			expect(yield* admitIntegrationProgress(nonProgress, host)).toEqual(nonProgress);
			expect(calls).toEqual([]);
			expect(logs).toEqual([]);
		}),
	testTimeout,
);

it.live(
	"matches replays by connection even after renaming and ignores other connections with the same name",
	() =>
		Effect.gen(function* () {
			const play = input({ progressPercent: 100, consumedOn: ["Kodi"] });
			const { host } = createHost({
				provider: "kodi",
				name: "Living room TV",
				events: [
					eventRecord({
						properties: {
							progressPercent: 100,
							consumedOn: ["Living room TV"],
							integrationSourceKey: "another",
						},
					}),
				],
			});
			const recorded = yield* admitIntegrationProgress(play, host);
			const properties = recorded.entityGroups[0]?.events[0]?.properties;
			expect(properties).toMatchObject({ integrationSourceKey, consumedOn: ["Living room TV"] });
			const replay = createHost({ provider: "kodi", events: [eventRecord({ properties })] });
			expect((yield* admitIntegrationProgress(play, replay.host)).entityGroups[0]?.events).toEqual(
				[],
			);
		}),
	testTimeout,
);

it.live(
	"keeps YouTube Music distinct on a named YouTube connection",
	() =>
		Effect.gen(function* () {
			const { host } = createHost({ name: "Desk", provider: "youtube" });
			const result = yield* admitIntegrationProgress(
				input({ progressPercent: 35, consumedOn: ["YouTube Music"] }),
				host,
			);
			expect(result.entityGroups[0]?.events[0]?.properties).toMatchObject({
				consumedOn: ["YouTube Music"],
			});
		}),
	testTimeout,
);

it.live.each(["not-a-number", "", 3])(
	"omits invalid or below-minimum progress %s from import writes",
	(progressPercent) =>
		Effect.gen(function* () {
			const { host, logs, calls } = createHost({ minimum: 5 });
			const admitted = yield* admitIntegrationProgress(input({ progressPercent }), host);
			const chunk = createMediaImportChunk(admitted);
			expect(chunk.items[0]?.events).toEqual([]);
			expect(chunk.items[0]?.relationships).toHaveLength(1);
			expect(calls).not.toContain("query");
			expect(logs[0]?.attributes).toMatchObject({
				itemIndex: 7,
				importRunId: "run-1",
				integrationId: "integration-1",
				reason: progressPercent === 3 ? "below_minimum_progress" : "invalid_progress",
			});
		}),
	testTimeout,
);

it.live(
	"clamps above maximum to completion while preserving unmodified numeric representations and timestamps",
	() =>
		Effect.gen(function* () {
			const { host } = createHost({ maximum: 95 });
			const normalized = yield* admitIntegrationProgress(
				input({ progressPercent: 97, consumedOn: ["Plex"] }),
				host,
			);
			expect(normalized.entityGroups[0]?.events[0]).toEqual({
				operationId: "event-1",
				eventSchemaSlug: "progress",
				occurredAt: "2026-01-01T00:00:00.000Z",
				properties: { integrationSourceKey, consumedOn: ["Plex"], progressPercent: 100 },
			});
			yield* Effect.forEach(
				[95, "35.555", 35.555],
				(progressPercent) => {
					const original = input({ progressPercent });
					return admitIntegrationProgress(original, host).pipe(
						Effect.map((admitted) =>
							expect(admitted.entityGroups[0]?.events[0]?.properties).toMatchObject({
								progressPercent,
							}),
						),
					);
				},
				{ concurrency: "unbounded" },
			);
		}),
	testTimeout,
);

it.live(
	"keeps website sources separate and suppresses duplicates within a produced batch",
	() =>
		Effect.gen(function* () {
			const { host } = createHost({
				name: "My browser",
				provider: "streaming_websites",
				events: [
					eventRecord({
						occurredAt: "2026-01-01T00:00:00.000Z",
						properties: { progressPercent: 35, integrationSourceKey, consumedOn: ["Plex"] },
					}),
					eventRecord({
						occurredAt: "2026-01-02T00:00:00.000Z",
						properties: { progressPercent: 50, integrationSourceKey, consumedOn: ["Other"] },
					}),
				],
			});
			const duplicate = yield* admitIntegrationProgress(
				input({ consumedOn: ["Plex"], progressPercent: "35" }),
				host,
			);
			expect(duplicate.entityGroups[0]?.events).toEqual([]);
			const distinctProperties: Readonly<Record<string, JsonValue>>[] = [
				{ progressPercent: 35, consumedOn: ["Other"] },
				{ progressPercent: 36, consumedOn: ["Plex"] },
			];
			yield* Effect.forEach(
				distinctProperties,
				(properties) => {
					const original = input(properties, { occurredAt: "2026-01-03T00:00:00.000Z" });
					const repeated = repeatEvents(original);
					return admitIntegrationProgress(repeated, host).pipe(
						Effect.map((admitted) =>
							expect(admitted.entityGroups[0]?.events).toMatchObject([{ properties }]),
						),
					);
				},
				{ concurrency: "unbounded" },
			);
		}),
	testTimeout,
);

it.live.each([
	{ admitted: 0, progressSince: undefined },
	{ admitted: 1, progressSince: "2026-01-02T00:00:00.000Z" },
	{ admitted: 0, progressSince: "2026-01-01T00:00:00.000Z" },
])(
	"compares a finished title only with progress since $progressSince",
	({ admitted, progressSince }) =>
		Effect.gen(function* () {
			const { host } = createHost({
				events: [
					eventRecord({
						occurredAt: "2026-01-01T12:00:00.000Z",
						properties: { integrationSourceKey, progressPercent: 100, consumedOn: ["YouTube"] },
					}),
				],
			});
			const result = yield* admitIntegrationProgress(
				input(
					{ progressPercent: 100, consumedOn: ["YouTube"] },
					{
						occurredAt: "2026-01-02T12:00:00.000Z",
						...(progressSince === undefined ? {} : { progressSince }),
					},
				),
				host,
			);
			expect(result.entityGroups[0]?.events).toHaveLength(admitted);
		}),
	testTimeout,
);

it.live(
	"lets a title be finished again soon after midnight when only the new day counts",
	() =>
		Effect.gen(function* () {
			const now = DateTime.toEpochMillis(yield* DateTime.now);
			const minutesAgo = (minutes: number) =>
				DateTime.formatIso(DateTime.makeUnsafe(now - minutes * 60_000));
			const finished = { progressPercent: 100, consumedOn: ["YouTube"] };
			const { host } = createHost({
				events: [
					eventRecord({
						occurredAt: minutesAgo(40),
						properties: { ...finished, integrationSourceKey },
					}),
				],
			});
			const again = (progressSince: string) =>
				admitIntegrationProgress(
					input(finished, { progressSince, occurredAt: minutesAgo(0) }),
					host,
				).pipe(Effect.map(({ entityGroups }) => entityGroups[0]?.events.length));
			expect(yield* again(minutesAgo(10))).toBe(1);
			expect(yield* again(minutesAgo(60))).toBe(0);
		}),
	testTimeout,
);

it.live(
	"admits a positional manga event without a percent and suppresses an identical repeat by position",
	() =>
		Effect.gen(function* () {
			const history = createHost({
				minimum: 5,
				events: [
					eventRecord({
						occurredAt: "2026-01-01T00:00:00.000Z",
						properties: {
							integrationSourceKey,
							consumedOn: ["Komga"],
							position: { position: 10, unit: "chapters" },
						},
					}),
				],
			});
			const advanced = input(
				{ consumedOn: ["Komga"], position: { position: 11, unit: "chapters" } },
				{},
				manga,
			);
			const repeated = repeatEvents(advanced);
			expect(yield* admitIntegrationProgress(repeated, history.host)).toMatchObject(advanced);
			const unchanged = createHost({
				events: [
					eventRecord({
						occurredAt: "2026-01-01T00:00:00.000Z",
						properties: {
							integrationSourceKey,
							consumedOn: ["Komga"],
							position: { position: 11, unit: "chapters" },
						},
					}),
				],
			});
			const duplicate = yield* admitIntegrationProgress(advanced, unchanged.host);
			expect(duplicate.entityGroups[0]?.events).toEqual([]);
			expect(unchanged.logs[0]?.attributes).toMatchObject({ reason: "duplicate_progress" });
		}),
	testTimeout,
);

it.live(
	"rejects progress carrying neither a percent nor a position for its schema",
	() =>
		Effect.gen(function* () {
			const { host, logs } = createHost();
			const empty = yield* admitIntegrationProgress(
				input({ consumedOn: ["Komga"] }, {}, manga),
				host,
			);
			const wrongSchema = yield* admitIntegrationProgress(
				input({ consumedOn: ["Komga"], position: { position: 3, unit: "chapters" } }),
				host,
			);
			expect(empty.entityGroups[0]?.events).toEqual([]);
			expect(wrongSchema.entityGroups[0]?.events).toEqual([]);
			expect(logs.map((log) => log.attributes?.["reason"])).toEqual([
				"invalid_progress",
				"invalid_progress",
			]);
		}),
	testTimeout,
);

it.live.each([
	{ minutes: 30, threshold: 2, suppressed: true },
	{ minutes: 180, threshold: 2, suppressed: false },
	{ minutes: 90, threshold: "1", suppressed: false },
	{ minutes: 30, suppressed: true, threshold: "invalid" },
	{ minutes: 30, threshold: 0, suppressed: true },
])(
	"debounces against committed history: $minutes minutes, threshold $threshold",
	({ minutes, threshold, suppressed }) =>
		Effect.gen(function* () {
			const now = yield* DateTime.now;
			const { host } = createHost({
				threshold,
				events: [
					eventRecord({
						occurredAt: DateTime.formatIso(DateTime.subtract(now, { minutes })),
						properties: { integrationSourceKey, consumedOn: ["Plex"], progressPercent: 100 },
					}),
					eventRecord({
						occurredAt: DateTime.formatIso(DateTime.subtract(now, { minutes: 1 })),
						properties: { progressPercent: 50, integrationSourceKey, consumedOn: ["Plex"] },
					}),
				],
			});
			const result = yield* admitIntegrationProgress(
				input({ consumedOn: ["Plex"], progressPercent: 100 }),
				host,
			);
			expect(result.entityGroups[0]?.events).toHaveLength(suppressed ? 0 : 1);
		}),
	testTimeout,
);

it.live(
	"uses the resolved episode identity and stable integration key across import executions",
	() =>
		Effect.gen(function* () {
			const { host, logs, queries } = createHost();
			const episode = input(
				{ consumedOn: ["Plex"], progressPercent: 100 },
				{ subjectEntityId: "episode-1", subjectEntitySchemaSlug: "show-episode" },
			);
			yield* Effect.forEach(
				[
					["integration-1", "run-1"],
					["integration-1", "run-2"],
					["integration-2", "run-3"],
				] as const,
				([integrationId, importRunId]) =>
					admitIntegrationProgress(
						{ ...episode, integration: { importRunId, integrationId } },
						host,
					),
			);
			const queryValues = ryotqlDocumentNodes(queries[0]);
			expect(queryValues).toContain("episode-1");
			expect(queryValues).toContain("show-episode");
			expect(queryValues).not.toContain("movie-1");
			expect(logs[0]?.attributes?.["claimKey"]).toBe(
				'["media.integration-progress.v1","integration-1","episode-1","show-episode","progress","Plex"]',
			);
			expect(logs[1]?.attributes?.["claimKey"]).toBe(logs[0]?.attributes?.["claimKey"]);
			expect(logs[2]?.attributes?.["claimKey"]).not.toBe(logs[0]?.attributes?.["claimKey"]);
			expect(logs.map((log) => log.attributes?.["importRunId"])).toEqual([
				"run-1",
				"run-2",
				"run-3",
			]);
		}),
	testTimeout,
);
