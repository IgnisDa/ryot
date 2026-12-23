import { afterEach, describe, expect } from "bun:test";

import { defineSandboxTestHost } from "@ryot-io/plugin-backend-sdk/testing";
import { DateTime, Effect } from "@ryot-io/plugin-kit/effect";
import type { JsonValue } from "@ryot-io/plugin-kit/schema";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { TestClock } from "effect/testing";

import {
	execution,
	hostSuccess,
	integrationRecord,
} from "../../../tests/backend/automations/automation-test-utils";
import {
	musicHistoryResponse,
	nextVideoHistoryPage,
	videoHistoryDay,
	videoHistoryResponse,
} from "../../../tests/backend/youtube-history-fixtures";
import { mediaFilesystem, resetMediaFilesystem } from "../../imports/ingestion.test-support";
import { MediaSandboxError } from "../../lib/failures";
import { confirmIntegrationSource } from "../source-state";
import definition, { runYoutubeYank } from "./youtube.sandbox";

afterEach(resetMediaFilesystem);

const signedOut = videoHistoryResponse([
	{
		itemSectionRenderer: {
			contents: [
				{
					messageRenderer: {
						button: { buttonRenderer: { navigationEndpoint: { signInEndpoint: { hack: true } } } },
					},
				},
			],
		},
	},
]);

const setup = (options: {
	readonly lastFinishedAt?: string;
	readonly settings?: Readonly<Record<string, JsonValue>>;
}) => {
	const claims = new Map<string, number>();
	const history: { music: unknown; videos: unknown; nextVideos: unknown } = {
		nextVideos: null,
		videos: videoHistoryResponse([]),
		music: musicHistoryResponse("Today", []),
	};
	const continuations: (string | undefined)[] = [];
	const host = defineSandboxTestHost(definition.manifest, {
		log: () => hostSuccess(null),
		span: () => hostSuccess(null),
		httpCall: () => Effect.die("Injected history owns fetching"),
		getPersistentValue: (key) =>
			Effect.map(DateTime.now, (now) =>
				(claims.get(key) ?? 0) > DateTime.toEpochMillis(now) ? true : null,
			),
		claimPersistentValue: (key, _value, ttl) =>
			Effect.map(DateTime.now, (now) => {
				claims.set(key, DateTime.toEpochMillis(now) + ttl * 1000);
				return { claimed: true as const };
			}),
		getCurrentIntegration: () =>
			hostSuccess(
				integrationRecord({
					lot: "yank",
					provider: "youtube",
					lastFinishedAt: options.lastFinishedAt ?? null,
					providerSpecifics: {
						syncMusic: true,
						syncVideos: true,
						countShorts: true,
						authCookie: "cookie",
						timezone: "Asia/Kolkata",
						...options.settings,
					},
				}),
			),
	});
	const client = {
		getMusicHistory: () => Effect.succeed<unknown>(history.music),
		getVideoHistory: (continuation?: string): Effect.Effect<unknown> => {
			continuations.push(continuation);
			return Effect.succeed(continuation === undefined ? history.videos : history.nextVideos);
		},
	};
	const collect = (startedAt: string) =>
		Effect.gen(function* () {
			yield* TestClock.setTime(Date.parse(startedAt));
			const fs = mediaFilesystem({});
			const output = yield* runYoutubeYank({}, host, { ...execution, startedAt }, () =>
				Effect.succeed(client),
			);
			const records = yield* fs.records();
			const groups = records.flatMap(({ group }) => group ?? []);
			yield* confirmIntegrationSource(
				{
					part: 0,
					final: true,
					runId: "run",
					batchId: startedAt,
					inputFingerprint: startedAt,
					confirmed: groups.flatMap(({ events }) =>
						events.flatMap(({ operationId, attribution }) =>
							operationId && attribution
								? [{ operationId, attribution, reason: null, result: "created" as const }]
								: [],
						),
					),
				},
				host,
			);
			return {
				shorts: records.flatMap(({ shortVideos }) => shortVideos ?? []),
				sourceFailure: "sourceFailure" in output ? output.sourceFailure : undefined,
				events: groups.flatMap(({ events, entityRef }) =>
					events.map(({ occurredAt, properties, progressSince }) => ({
						occurredAt,
						progressSince,
						percent: properties["progressPercent"],
						entity:
							entityRef.kind === "resolved"
								? `${entityRef.entitySchemaSlug}:${entityRef.externalId}`
								: null,
					})),
				),
			};
		});
	return { client, collect, history, continuations };
};

const progress = ({
	events,
}: {
	readonly events: ReadonlyArray<{ entity: null | string; percent: JsonValue | undefined }>;
}) => events.map(({ entity, percent }) => [entity, percent]);

describe("YouTube yank", () => {
	it.effect(
		"finishes a song at its second sync however long the day, or at once just before midnight",
		() =>
			Effect.gen(function* () {
				const longDay = setup({ settings: { syncVideos: false, timezone: "America/New_York" } });
				longDay.history.music = musicHistoryResponse("Today", [{ videoId: "v1", title: "First" }]);
				expect(progress(yield* longDay.collect("2026-11-01T04:00:00Z"))).toEqual([
					["music:v1", 35],
				]);
				expect(progress(yield* longDay.collect("2026-11-02T04:30:00Z"))).toEqual([
					["music:v1", 100],
				]);
				const evening = setup({ settings: { timezone: "UTC", syncVideos: false } });
				evening.history.music = longDay.history.music;
				expect(progress(yield* evening.collect("2026-01-01T23:49:59Z"))).toEqual([
					["music:v1", 35],
				]);
				evening.history.music = musicHistoryResponse("Today", [{ videoId: "v2", title: "Second" }]);
				expect(progress(yield* evening.collect("2026-01-01T23:50:00Z"))).toEqual([
					["music:v2", 100],
				]);
			}),
		testTimeout,
	);

	it.effect(
		"records a song as started, then finished, once a day",
		() =>
			Effect.gen(function* () {
				const { collect, history } = setup({ settings: { syncVideos: false } });
				history.music = musicHistoryResponse("Today", [
					{ videoId: "v1", title: "First" },
					{ videoId: "v2", title: "Second" },
					{ videoId: "v1", title: "First duplicate" },
				]);
				expect(progress(yield* collect("2026-01-01T06:00:00Z"))).toEqual([
					["music:v1", 35],
					["music:v2", 35],
				]);
				expect(progress(yield* collect("2026-01-01T06:05:00Z"))).toEqual([
					["music:v1", 100],
					["music:v2", 100],
				]);
				expect(progress(yield* collect("2026-01-01T06:10:00Z"))).toEqual([]);
			}),
		testTimeout,
	);

	it.effect(
		"records how much of a video was watched and leaves out opened, running and Music ones",
		() =>
			Effect.gen(function* () {
				const { collect, history } = setup({});
				history.music = musicHistoryResponse("Last week", [{ title: "Clip", videoId: "clip" }]);
				history.videos = videoHistoryResponse([
					videoHistoryDay("Today", [
						{ percent: 40, title: "Half", videoId: "half" },
						{ percent: 97, title: "Nearly", videoId: "nearly" },
						{ percent: 40, videoId: "half", title: "Half again" },
						{ percent: 10, title: "Opened", videoId: "opened" },
						{ percent: 100, title: "Clip", videoId: "clip" },
						{ percent: 100, title: "Live", length: "LIVE", videoId: "live" },
						{ title: "Unwatched", videoId: "unwatched" },
					]),
					videoHistoryDay("Yesterday", [{ percent: 100, title: "Before", videoId: "before" }]),
				]);
				expect(progress(yield* collect("2026-01-01T06:00:00Z"))).toEqual([
					["video:half", 40],
					["video:nearly", 100],
				]);
				expect(progress(yield* collect("2026-01-01T06:05:00Z"))).toEqual([]);
			}),
		testTimeout,
	);

	it.effect(
		"catches up on yesterday without repeating what was recorded then, and records a rewatch today",
		() =>
			Effect.gen(function* () {
				const { collect, history } = setup({ lastFinishedAt: "2026-01-01T06:00:00Z" });
				history.videos = videoHistoryResponse([
					videoHistoryDay("Today", [
						{ percent: 100, title: "Seen", videoId: "seen" },
						{ percent: 60, title: "Late", videoId: "late" },
					]),
				]);
				expect((yield* collect("2026-01-01T18:00:00Z")).events).toEqual([
					{
						percent: 60,
						entity: "video:late",
						occurredAt: "2026-01-01T18:00:00Z",
						progressSince: "2025-12-31T18:30:00.000Z",
					},
					{
						percent: 100,
						entity: "video:seen",
						occurredAt: "2026-01-01T18:00:00Z",
						progressSince: "2025-12-31T18:30:00.000Z",
					},
				]);
				history.videos = videoHistoryResponse([
					videoHistoryDay("Today", [{ percent: 100, title: "Seen", videoId: "seen" }]),
					videoHistoryDay("Yesterday", [
						{ percent: 100, title: "Seen", videoId: "seen" },
						{ percent: 100, title: "Late", videoId: "late" },
					]),
				]);
				expect((yield* collect("2026-01-01T18:40:00Z")).events).toEqual([
					{
						percent: 100,
						entity: "video:late",
						occurredAt: "2026-01-01T18:29:59.999Z",
						progressSince: "2025-12-31T18:30:00.000Z",
					},
					{
						percent: 100,
						entity: "video:seen",
						occurredAt: "2026-01-01T18:40:00Z",
						progressSince: "2026-01-01T18:30:00.000Z",
					},
				]);
				expect((yield* collect("2026-01-02T18:00:00Z")).events).toEqual([]);
			}),
		testTimeout,
	);

	it.effect(
		"follows a long day onto the next page and stops at the first older day",
		() =>
			Effect.gen(function* () {
				const { collect, history, continuations } = setup({ settings: { syncMusic: false } });
				history.videos = videoHistoryResponse([
					videoHistoryDay("Today", [{ percent: 50, title: "One", videoId: "one" }]),
					nextVideoHistoryPage("second"),
				]);
				history.nextVideos = {
					onResponseReceivedActions: [
						{
							appendContinuationItemsAction: {
								continuationItems: [
									videoHistoryDay("Today", [{ percent: 50, title: "Two", videoId: "two" }]),
									videoHistoryDay("Sunday", [{ percent: 50, title: "Old", videoId: "old" }]),
									nextVideoHistoryPage("third"),
								],
							},
						},
					],
				};
				expect(progress(yield* collect("2026-01-01T06:00:00Z"))).toEqual([
					["video:one", 50],
					["video:two", 50],
				]);
				expect(continuations).toEqual([undefined, "second"]);
			}),
		testTimeout,
	);

	it.effect(
		"keeps what it read and reports the sync as incomplete when a day never seems to end",
		() =>
			Effect.gen(function* () {
				const { collect, history } = setup({ settings: { syncMusic: false } });
				const today = videoHistoryDay("Today", [{ percent: 50, title: "One", videoId: "one" }]);
				history.videos = videoHistoryResponse([today, nextVideoHistoryPage("next")]);
				history.nextVideos = {
					onResponseReceivedActions: [
						{
							appendContinuationItemsAction: {
								continuationItems: [today, nextVideoHistoryPage("next")],
							},
						},
					],
				};
				const result = yield* collect("2026-01-01T06:00:00Z");
				expect(progress(result)).toEqual([["video:one", 50]]);
				expect(result.sourceFailure).toBe("source-fetch-failed");
			}),
		testTimeout,
	);

	it.effect(
		"counts the different Shorts of today and yesterday, also when videos are off",
		() =>
			Effect.gen(function* () {
				const { collect, history } = setup({
					settings: { syncVideos: false },
					lastFinishedAt: "2026-01-01T06:00:00Z",
				});
				history.videos = videoHistoryResponse([
					videoHistoryDay("Today", [{ percent: 50, title: "One", videoId: "one" }], ["a", "b"]),
					videoHistoryDay("Today", [], ["b", "c"]),
					videoHistoryDay("Yesterday", [], ["a"]),
				]);
				const result = yield* collect("2026-01-01T18:40:00Z");
				expect(result.events).toEqual([]);
				expect(result.shorts).toEqual([
					{
						count: 1,
						app: "YouTube",
						calendarDate: "2026-01-01",
						occurredAt: "2026-01-01T18:29:59.999Z",
					},
					{
						count: 3,
						app: "YouTube",
						calendarDate: "2026-01-02",
						occurredAt: "2026-01-01T18:40:00Z",
					},
				]);
				const off = setup({ settings: { countShorts: false } });
				off.history.videos = history.videos;
				expect((yield* off.collect("2026-01-01T18:40:00Z")).shorts).toEqual([]);
			}),
		testTimeout,
	);

	it.effect(
		"keeps the songs and reports the sync as incomplete when only the videos cannot be read",
		() =>
			Effect.gen(function* () {
				const { collect, history } = setup({});
				history.videos = signedOut;
				history.music = musicHistoryResponse("Today", [{ videoId: "v1", title: "First" }]);
				const result = yield* collect("2026-01-01T06:00:00Z");
				expect(progress(result)).toEqual([["music:v1", 35]]);
				expect(result.sourceFailure).toBe("source-fetch-failed");
			}),
		testTimeout,
	);

	it.effect(
		"leaves videos to a later sync when the songs among them cannot be told apart",
		() =>
			Effect.gen(function* () {
				const { collect, history } = setup({});
				history.music = signedOut;
				history.videos = videoHistoryResponse([
					videoHistoryDay("Today", [
						{ percent: 100, title: "Song", videoId: "song" },
						{ percent: 40, title: "Half", videoId: "half" },
					]),
				]);
				const result = yield* collect("2026-01-01T06:00:00Z");
				expect(progress(result)).toEqual([]);
				expect(result.sourceFailure).toBe("source-fetch-failed");
				history.music = musicHistoryResponse("Today", [{ title: "Song", videoId: "song" }]);
				expect(progress(yield* collect("2026-01-01T06:05:00Z"))).toEqual([
					["music:song", 35],
					["video:half", 40],
				]);
			}),
		testTimeout,
	);

	it.effect(
		"fails when neither history can be read",
		() =>
			Effect.gen(function* () {
				const { client, collect, history } = setup({});
				history.videos = signedOut;
				client.getMusicHistory = () => Effect.succeed({});
				const error = yield* Effect.flip(collect("2026-01-01T06:00:00Z"));
				expect(error).toBeInstanceOf(MediaSandboxError);
			}),
		testTimeout,
	);
});
