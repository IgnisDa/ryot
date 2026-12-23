import {
	type ExecutionMetadata,
	executionStartedAt,
	type ScriptHost,
} from "@ryot-io/plugin-backend-sdk/core";
import { readImportCapture } from "@ryot-io/plugin-backend-sdk/imports";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { DateTime, Effect, Result, Schema } from "@ryot-io/plugin-kit/effect";

import {
	createYoutubeHistoryClient,
	type HistoryClientFactory,
	YoutubeAccountSettings,
} from "../../lib/vendors/youtube-history";
import { buildHistory } from "../../providers/music/youtube-music/shared";
import { readVideoHistory } from "../../providers/video/youtube/history";
import { captureIntegrationWindow } from "../artifacts";
import { integrationRecordId } from "../identity";
import { IntegrationWindowOutput, YankInput } from "../schemas";
import { confirmIntegrationSource, integrationSourceAttribution } from "../source-state";

const definitionSlug = "integration.youtube";
const WINDOW_SIZE = 100;
/** YouTube reports 10% for every video that was opened, however briefly. */
const OPENED_PERCENT = 10;

const YoutubeSettings = Schema.Struct({
	...YoutubeAccountSettings.fields,
	syncMusic: Schema.optional(Schema.Boolean),
	syncVideos: Schema.optional(Schema.Boolean),
});

const Song = Schema.Struct({
	title: Schema.String,
	videoId: Schema.String,
	kind: Schema.Literal("song"),
});
const Video = Schema.Struct({
	daysAgo: Schema.Int,
	title: Schema.String,
	videoId: Schema.String,
	kind: Schema.Literal("video"),
	progressPercent: Schema.Finite,
});
const Cursor = Schema.Struct({
	offset: Schema.Int,
	timezone: Schema.String,
	occurredAt: Schema.String,
	incomplete: Schema.Boolean,
	integrationId: Schema.String,
	entries: Schema.Array(Schema.Union([Song, Video])),
});
const cursorJson = Schema.fromJsonString(Cursor);

export const dailyProgressWindow = (timezone: string, startedAt: string) => {
	const zoned = DateTime.makeZonedUnsafe(startedAt, { timeZone: timezone });
	const ttlSeconds = Math.max(
		1,
		Math.ceil(
			(DateTime.toEpochMillis(DateTime.endOf(zoned, "day")) + 1 - DateTime.toEpochMillis(zoned)) /
				1_000,
		),
	);
	return {
		ttlSeconds,
		isFinalWindow: ttlSeconds <= 10 * 60,
		localDate: DateTime.formatIsoDate(zoned),
	};
};

/** The local day `daysAgo` before the sync, which the history still lists until the day after ends. */
const watchedDay = (cursor: typeof Cursor.Type, daysAgo: number) => {
	const day = DateTime.subtract(
		DateTime.makeZonedUnsafe(cursor.occurredAt, { timeZone: cursor.timezone }),
		{ days: daysAgo },
	);
	return {
		localDate: DateTime.formatIsoDate(day),
		startsAt: DateTime.formatIso(DateTime.startOf(day, "day")),
		listedUntil: DateTime.toEpochMillis(DateTime.endOf(DateTime.add(day, { days: 1 }), "day")) + 1,
		occurredAt: daysAgo === 0 ? cursor.occurredAt : DateTime.formatIso(DateTime.endOf(day, "day")),
	};
};

const collect = Effect.fn(function* (
	host: Pick<ScriptHost, "log" | "getCurrentIntegration">,
	startedAt: string,
	signIn: (authCookie: string, timezone: string) => ReturnType<HistoryClientFactory>,
) {
	const integration = yield* host.getCurrentIntegration();
	const { timezone, syncMusic, authCookie, syncVideos } = yield* Schema.decodeUnknownEffect(
		YoutubeSettings,
	)(integration.providerSpecifics);
	const client = yield* signIn(authCookie, timezone);
	const music =
		syncMusic === false ? null : yield* Effect.result(buildHistory(client, timezone, startedAt));
	const videos =
		syncVideos === false
			? null
			: yield* Effect.result(readVideoHistory(client, integration.lastFinishedAt === null ? 1 : 2));
	const songsFailure = music !== null && Result.isFailure(music) ? music.failure : undefined;
	const videosFailure = videos !== null && Result.isFailure(videos) ? videos.failure : undefined;
	const failure = songsFailure ?? videosFailure;
	const nothingRead =
		(music === null || songsFailure !== undefined) &&
		(videos === null || videosFailure !== undefined);
	if (failure !== undefined && nothingRead) {
		return yield* failure;
	}
	if (failure !== undefined) {
		yield* host.log([
			{
				level: "warning",
				attributes: { reason: failure.message },
				message: "Only one of the YouTube histories could be read",
			},
		]);
	}
	const played =
		music !== null && Result.isSuccess(music) ? music.success : { songs: [], videoIds: [] };
	const playedIds = new Set(played.videoIds);
	const songs = [...new Map(played.songs.map((song) => [song.videoId, song])).values()];
	const watched = videos !== null && Result.isSuccess(videos) ? videos.success : [];
	const cursor: typeof Cursor.Type = {
		timezone,
		offset: 0,
		occurredAt: startedAt,
		integrationId: integration.id,
		incomplete: failure !== undefined,
		entries: [
			...songs.map(({ title, videoId }) => ({ title, videoId, kind: "song" as const })),
			...watched
				.filter(
					({ videoId, watchedPercent }) =>
						!playedIds.has(videoId) &&
						watchedPercent > OPENED_PERCENT &&
						watchedPercent >= integration.minimumProgress,
				)
				.map(({ title, videoId, daysAgo, watchedPercent }) => ({
					title,
					videoId,
					daysAgo,
					kind: "video" as const,
					progressPercent: watchedPercent > integration.maximumProgress ? 100 : watchedPercent,
				})),
		],
	};
	return cursor;
});

/** YouTube Music lists the songs of a day without how much was played: first seen, then finished. */
const songProgress = Effect.fn(function* (
	{ title, videoId }: typeof Song.Type,
	cursor: typeof Cursor.Type,
	host: Pick<ScriptHost, "getPersistentValue">,
) {
	const { localDate, ttlSeconds, isFinalWindow } = dailyProgressWindow(
		cursor.timezone,
		cursor.occurredAt,
	);
	const key = `${cursor.integrationId}:${videoId}:${localDate}`;
	if ((yield* host.getPersistentValue(`${key}:completed`)) === true) {
		return null;
	}
	const seen = yield* host.getPersistentValue(`${key}:seen`);
	const progressPercent = isFinalWindow || seen === true ? 100 : 35;
	return {
		entitySchemaSlug: "music",
		providerSlug: "music.youtube-music",
		event: {
			eventSchemaSlug: "progress",
			occurredAt: cursor.occurredAt,
			properties: { progressPercent, consumedOn: ["YouTube Music"] },
			operationId: yield* integrationRecordId(["integration-source-event", key, progressPercent]),
			attribution: yield* integrationSourceAttribution(
				videoId,
				title,
				progressPercent === 100 ? [`${key}:seen`, `${key}:completed`] : [`${key}:seen`],
				DateTime.toEpochMillis(DateTime.makeUnsafe(cursor.occurredAt)) + ttlSeconds * 1000,
			),
		},
	};
});

const videoProgress = Effect.fn(function* (
	{ title, videoId, daysAgo, progressPercent }: typeof Video.Type,
	cursor: typeof Cursor.Type,
	host: Pick<ScriptHost, "getPersistentValue">,
) {
	const { startsAt, localDate, occurredAt, listedUntil } = watchedDay(cursor, daysAgo);
	const key = `${cursor.integrationId}:video:${videoId}:${localDate}:${progressPercent}`;
	if ((yield* host.getPersistentValue(key)) === true) {
		return null;
	}
	return {
		entitySchemaSlug: "video",
		providerSlug: "video.youtube",
		event: {
			occurredAt,
			progressSince: startsAt,
			eventSchemaSlug: "progress",
			properties: { progressPercent, consumedOn: ["YouTube"] },
			operationId: yield* integrationRecordId(["integration-source-event", key]),
			attribution: yield* integrationSourceAttribution(videoId, title, [key], listedUntil),
		},
	};
});

export const runYoutubeYank = (
	input: typeof YankInput.Type,
	host: Pick<
		ScriptHost,
		| "log"
		| "span"
		| "httpCall"
		| "getPersistentValue"
		| "claimPersistentValue"
		| "getCurrentIntegration"
	>,
	execution: ExecutionMetadata,
	createClient: HistoryClientFactory = createYoutubeHistoryClient,
) =>
	Effect.gen(function* () {
		if (input.ingestionConfirmation) {
			return {
				...(yield* confirmIntegrationSource(input.ingestionConfirmation, host)),
				carryFile: null,
			};
		}
		const cursor = input.ingestionArtifacts
			? yield* Schema.decodeEffect(cursorJson)(
					new TextDecoder().decode(yield* readImportCapture("carry")),
				)
			: yield* collect(host, yield* executionStartedAt(execution), (authCookie, timezone) =>
					createClient(host, authCookie, timezone),
				);
		const entries = cursor.entries.slice(cursor.offset, cursor.offset + WINDOW_SIZE);
		const groups = yield* Effect.forEach(entries, (entry, index) =>
			(entry.kind === "song"
				? songProgress(entry, cursor, host)
				: videoProgress(entry, cursor, host)
			).pipe(
				Effect.map(
					(progress) =>
						progress && {
							events: [progress.event],
							collectionMemberships: [],
							itemIndex: cursor.offset + index,
							entityRef: {
								sourceLabel: entry.title,
								externalId: entry.videoId,
								kind: "resolved" as const,
								providerSlug: progress.providerSlug,
								entitySchemaSlug: progress.entitySchemaSlug,
							},
						},
				),
			),
		);
		const entityGroups = groups.filter((group) => group !== null);
		yield* host.span([
			{
				name: "youtube.history.resolved",
				attributes: {
					timezone: cursor.timezone,
					incomplete: cursor.incomplete,
					emittedCount: entityGroups.length,
					historyCount: cursor.entries.length,
					skippedCount: entries.length - entityGroups.length,
				},
			},
		]);
		const offset = cursor.offset + entries.length;
		const next = offset < cursor.entries.length ? { ...cursor, offset } : null;
		return yield* captureIntegrationWindow(
			definitionSlug,
			{
				entityGroups,
				failures: [],
				...(next === null && cursor.incomplete
					? { sourceFailure: "source-fetch-failed" as const }
					: {}),
			},
			next ? yield* Schema.encodeEffect(cursorJson)(next) : null,
		);
	});

export default defineOperation({
	input: YankInput,
	name: "YouTube yank",
	slug: definitionSlug,
	output: IntegrationWindowOutput,
	run: (input, host, execution) =>
		runYoutubeYank(input, host, execution).pipe(Effect.map((output) => ({ output }))),
});
