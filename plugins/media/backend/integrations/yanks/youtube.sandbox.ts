import {
	type ExecutionMetadata,
	executionStartedAt,
	type ScriptHost,
} from "@ryot-io/plugin-backend-sdk/core";
import { readImportCapture } from "@ryot-io/plugin-backend-sdk/imports";
import { defineOperation, OperationRejectedError } from "@ryot-io/plugin-backend-sdk/operation";
import { DateTime, Effect, Result, Schema } from "@ryot-io/plugin-kit/effect";
import { TimeZone } from "@ryot-io/plugin-kit/schema";

import { shortVideoApps } from "../../../shared/short-videos";
import { localDayOf } from "../../lib/local-day";
import {
	createYoutubeHistoryClient,
	type HistoryClientFactory,
	YoutubeAccountSettings,
} from "../../lib/vendors/youtube-history";
import { buildHistory } from "../../providers/music/youtube-music/shared";
import { readVideoHistory } from "../../providers/video/youtube/history";
import { captureIntegrationWindow } from "../artifacts";
import { IntegrationWindowOutput, YankInput } from "../schemas";
import { claimedSourceEvent, confirmIntegrationSource } from "../source-state";

const definitionSlug = "integration.youtube";
const WINDOW_SIZE = 100;
/** YouTube reports 10% for every video that was opened, however briefly. */
const OPENED_PERCENT = 10;
/** A song first seen this close to midnight has no later sync that day to finish it. */
const LAST_SYNC_MS = 10 * 60 * 1_000;

const YoutubeSettings = Schema.Struct({
	...YoutubeAccountSettings.fields,
	syncMusic: Schema.Boolean,
	syncVideos: Schema.Boolean,
	countShorts: Schema.Boolean,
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
	timezone: TimeZone,
	occurredAt: Schema.String,
	incomplete: Schema.Boolean,
	integrationId: Schema.String,
	entries: Schema.Array(Schema.Union([Song, Video])),
	shorts: Schema.Array(Schema.Struct({ count: Schema.Int, daysAgo: Schema.Int })),
});
const cursorJson = Schema.fromJsonString(Cursor);

const localDay = ({ timezone, occurredAt }: typeof Cursor.Type, daysAgo: number) =>
	localDayOf(occurredAt, timezone, daysAgo);

/** The moment to record something of a day at: now, or the end of a day that is over. */
const recordedAt = (cursor: typeof Cursor.Type, daysAgo: number) =>
	daysAgo === 0
		? cursor.occurredAt
		: DateTime.formatIso(DateTime.makeUnsafe(localDay(cursor, daysAgo).endsAt - 1));

const collect = Effect.fn(function* (
	host: Pick<ScriptHost, "log" | "getCurrentIntegration">,
	startedAt: string,
	signIn: (authCookie: string, timezone: string) => ReturnType<HistoryClientFactory>,
) {
	const integration = yield* host.getCurrentIntegration();
	const { timezone, syncMusic, authCookie, syncVideos, countShorts } =
		yield* Schema.decodeUnknownEffect(YoutubeSettings)(integration.providerSpecifics);
	const client = yield* signIn(authCookie, timezone);
	const music = syncMusic ? yield* Effect.result(buildHistory(client, timezone, startedAt)) : null;
	const videos =
		syncVideos || countShorts
			? yield* Effect.result(readVideoHistory(client, integration.lastFinishedAt === null ? 1 : 2))
			: null;
	const songsFailure = music !== null && Result.isFailure(music) ? music.failure : undefined;
	const videosFailure = videos !== null && Result.isFailure(videos) ? videos.failure : undefined;
	const failures = [songsFailure, videosFailure].filter((failure) => failure !== undefined);
	const failure =
		failures.find((entry) => entry instanceof OperationRejectedError) ?? failures.at(0);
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
				message: "Only one of the YouTube histories could be read",
				attributes: {
					reason: failure instanceof OperationRejectedError ? failure.reason.key : failure.message,
				},
			},
		]);
	}
	const played =
		music !== null && Result.isSuccess(music) ? music.success : { songs: [], videoIds: [] };
	const playedIds = new Set(played.videoIds);
	const songs = [...new Map(played.songs.map((song) => [song.videoId, song])).values()];
	const watched =
		videos !== null && Result.isSuccess(videos)
			? videos.success
			: { videos: [], shorts: [], complete: true };
	if (!watched.complete) {
		yield* host.log([
			{
				level: "warning",
				attributes: { videoCount: watched.videos.length },
				message: "The YouTube history of the day was too long to read whole",
			},
		]);
	}
	const cursor: typeof Cursor.Type = {
		timezone,
		offset: 0,
		occurredAt: startedAt,
		integrationId: integration.id,
		shorts: countShorts ? watched.shorts : [],
		incomplete: failure !== undefined || !watched.complete,
		entries: [
			...songs.map(({ title, videoId }) => ({ title, videoId, kind: "song" as const })),
			// Without the YouTube Music history, its songs would pass for videos.
			...(syncVideos && songsFailure === undefined ? watched.videos : [])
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
	const { endsAt, localDate } = localDay(cursor, 0);
	const key = `${cursor.integrationId}:${videoId}:${localDate}`;
	if ((yield* host.getPersistentValue(`${key}:completed`)) === true) {
		return null;
	}
	const seen = yield* host.getPersistentValue(`${key}:seen`);
	const isLastSync = endsAt - Date.parse(cursor.occurredAt) <= LAST_SYNC_MS;
	const progressPercent = isLastSync || seen === true ? 100 : 35;
	return {
		entitySchemaSlug: "music",
		providerSlug: "music.youtube-music",
		event: {
			eventSchemaSlug: "progress",
			occurredAt: cursor.occurredAt,
			properties: { progressPercent, consumedOn: ["YouTube Music"] },
			...(yield* claimedSourceEvent({
				expiresAt: endsAt,
				sourceLabel: title,
				sourceIdentifier: videoId,
				id: [key, progressPercent],
				keys: progressPercent === 100 ? [`${key}:seen`, `${key}:completed`] : [`${key}:seen`],
			})),
		},
	};
});

const videoProgress = Effect.fn(function* (
	{ title, videoId, daysAgo, progressPercent }: typeof Video.Type,
	cursor: typeof Cursor.Type,
	host: Pick<ScriptHost, "getPersistentValue">,
) {
	const { startsAt, localDate } = localDay(cursor, daysAgo);
	const key = `${cursor.integrationId}:video:${videoId}:${localDate}:${progressPercent}`;
	if ((yield* host.getPersistentValue(key)) === true) {
		return null;
	}
	return {
		entitySchemaSlug: "video",
		providerSlug: "video.youtube",
		event: {
			progressSince: startsAt,
			eventSchemaSlug: "progress",
			occurredAt: recordedAt(cursor, daysAgo),
			properties: { progressPercent, consumedOn: ["YouTube"] },
			...(yield* claimedSourceEvent({
				id: [key],
				keys: [key],
				sourceLabel: title,
				sourceIdentifier: videoId,
				// The history lists a day until the one after it ends.
				expiresAt: localDay(cursor, daysAgo - 1).endsAt,
			})),
		},
	};
});

const shortVideoDays = (cursor: typeof Cursor.Type) =>
	cursor.shorts.map(({ count, daysAgo }) => ({
		count,
		app: shortVideoApps.youtube,
		occurredAt: recordedAt(cursor, daysAgo),
		calendarDate: localDay(cursor, daysAgo).localDate,
	}));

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
				shortVideos: cursor.offset === 0 ? shortVideoDays(cursor) : [],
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
