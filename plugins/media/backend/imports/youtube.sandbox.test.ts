import { afterEach, expect } from "bun:test";

import { Effect, Result, Schema } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { catalogMessage } from "../../shared/messages.generated";
import {
	collectMediaWindows,
	mediaFilesystem,
	resetMediaFilesystem,
} from "./ingestion.test-support";
import youtube from "./youtube.sandbox";

afterEach(resetMediaFilesystem);

const encoder = new TextEncoder();
const settings = {
	importMusic: true,
	countShorts: false,
	monitorChannels: true,
	timezone: "Asia/Kolkata",
};
/** A ZIP holding one uncompressed file, up to the directory the import reads elsewhere. */
const archived = (path: string, contents: string) => {
	const name = `Takeout/YouTube and YouTube Music/${path}`;
	const header = new Uint8Array(30);
	const fields = new DataView(header.buffer);
	fields.setUint32(0, 0x04034b50, true);
	fields.setUint16(26, encoder.encode(name).length, true);
	const size = encoder.encode(contents).length;
	return {
		entry: { name, size, compression: 0, localOffset: 0, compressedSize: size },
		uploadToken: new Uint8Array([
			...header,
			...encoder.encode(name),
			...encoder.encode(contents),
			...new Uint8Array(64),
		]),
	};
};

const link = (videoId: string) => `https://www.youtube.com/watch?v=${videoId}`;
const opened = (videoId: string, time: string, title = `Video ${videoId}`) => ({
	time,
	header: "YouTube",
	products: ["YouTube"],
	titleUrl: link(videoId),
	title: `Watched ${title}`,
	padding: "x".repeat(60_000),
});
const played = (videoId: string, time: string) => ({
	...opened(videoId, time, `Song ${videoId}`),
	header: "YouTube Music",
	titleUrl: `https://music.youtube.com/watch?v=${videoId}`,
});

const collect = Effect.fn(function* (
	name: string,
	contents: string,
	overrides: Partial<typeof settings> = {},
) {
	const { entry, uploadToken } = archived(name, contents);
	const fs = mediaFilesystem({ uploadToken });
	const records = yield* collectMediaWindows(youtube, fs, {
		entry,
		settings: { ...settings, ...overrides },
	});
	return {
		fs,
		groups: records.flatMap(({ group }) => group ?? []),
		shorts: records.flatMap(({ shortVideos }) => shortVideos ?? []),
	};
});

const history = Effect.fn(function* (
	rows: readonly unknown[],
	overrides?: Partial<typeof settings>,
) {
	const contents = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(rows);
	return yield* collect("history/watch-history.json", contents, overrides);
});

const plays = (groups: Effect.Success<ReturnType<typeof collect>>["groups"]) =>
	groups
		.flatMap(({ events, entityRef }) =>
			events.map(({ openFor, occurredAt, properties }) => ({
				openFor,
				occurredAt,
				consumedOn: properties["consumedOn"],
				id: entityRef.kind === "resolved" ? entityRef.externalId : null,
			})),
		)
		.sort((left, right) => Date.parse(right.occurredAt) - Date.parse(left.occurredAt));

it.live(
	"measures how long each video stayed open across file windows and leaves out the skipped ones",
	() =>
		Effect.gen(function* () {
			const { fs, groups } = yield* history([
				opened("newestVideo", "2026-03-01T10:20:00Z"),
				played("songPlayed1", "2026-03-01T10:19:50Z"),
				{ header: "YouTube", title: "Viewed a post", time: "2026-03-01T10:19:45Z" },
				opened("longWatched", "2026-03-01T10:10:00.500Z"),
				opened("quickSkip11", "2026-03-01T10:09:30Z"),
				opened("goneVideo11", "2026-03-01T10:05:00Z", link("goneVideo11")),
				opened("beforeGone1", "2026-03-01T10:03:00Z"),
				opened("overNight11", "2026-02-28T22:00:00Z"),
			]);
			expect(fs.reads.some(({ offset }) => offset > 0)).toBe(true);
			expect(plays(groups)).toEqual([
				{
					openFor: null,
					id: "newestVideo",
					consumedOn: ["YouTube"],
					occurredAt: "2026-03-01T10:20:00.000Z",
				},
				{
					id: "songPlayed1",
					openFor: undefined,
					consumedOn: ["YouTube Music"],
					occurredAt: "2026-03-01T10:19:50.000Z",
				},
				{
					openFor: 599.5,
					id: "longWatched",
					consumedOn: ["YouTube"],
					occurredAt: "2026-03-01T10:10:00.500Z",
				},
				{
					openFor: 120,
					id: "beforeGone1",
					consumedOn: ["YouTube"],
					occurredAt: "2026-03-01T10:03:00.000Z",
				},
				{
					openFor: 43_380,
					id: "overNight11",
					consumedOn: ["YouTube"],
					occurredAt: "2026-02-28T22:00:00.000Z",
				},
			]);
			const overnight = groups.find(
				({ entityRef }) => entityRef.sourceLabel === "Video overNight11",
			);
			expect(overnight?.events[0]?.unlessPlayedIn).toEqual({
				endsAt: Date.parse("2026-03-01T18:30:00Z"),
				startsAt: Date.parse("2026-02-28T18:30:00Z"),
			});
		}),
	testTimeout,
);

it.live(
	"leaves songs out of the history when music is off",
	() =>
		Effect.gen(function* () {
			const { groups } = yield* history(
				[
					played("songPlayed1", "2026-03-01T10:20:00Z"),
					opened("someVideo11", "2026-03-01T10:00:00Z"),
				],
				{ importMusic: false },
			);
			expect(plays(groups).map(({ id }) => id)).toEqual(["someVideo11"]);
		}),
	testTimeout,
);

it.live(
	"looks up every video of a day when Shorts are counted, however briefly it stayed open",
	() =>
		Effect.gen(function* () {
			const rows = [
				opened("newestVideo", "2026-03-01T18:40:00Z"),
				played("songPlayed1", "2026-03-01T18:39:50Z"),
				opened("quickSkip11", "2026-03-01T18:20:10Z"),
				opened("goneVideo11", "2026-03-01T18:20:05Z", link("goneVideo11")),
				opened("quickSkip22", "2026-03-01T18:20:00Z"),
			];
			const { shorts } = yield* history(rows, { countShorts: true });
			const lookedUp = Object.groupBy(shorts, ({ calendarDate }) => calendarDate);
			expect(
				Object.entries(lookedUp).map(([date, videos]) => [
					date,
					videos?.flatMap(({ unsorted }) => unsorted?.externalIds ?? []),
				]),
			).toEqual([
				["2026-03-01", ["quickSkip11", "quickSkip22"]],
				["2026-03-02", ["newestVideo"]],
			]);
			expect(shorts.every(({ app, count }) => app === "YouTube" && count === 0)).toBe(true);
			expect((yield* history(rows)).shorts).toEqual([]);
		}),
	testTimeout,
);

it.live(
	"files playlist entries under the playlist's name",
	() =>
		Effect.gen(function* () {
			const { groups } = yield* collect(
				"playlists/Road trip-videos.csv",
				"Video ID,Playlist Video Creation Timestamp\nsavedVideo1,2024-01-02T03:04:05+00:00\n\n\n",
			);
			expect(groups).toMatchObject([
				{
					events: [],
					collectionMemberships: [{ collectionName: "Road trip" }],
					entityRef: { kind: "unresolved", identifierValue: "savedVideo1" },
				},
			]);
		}),
	testTimeout,
);

it.live.each([true, false])(
	"follows subscribed channels only when asked: %s",
	(monitorChannels) =>
		Effect.gen(function* () {
			const { groups } = yield* collect(
				"subscriptions/subscriptions.csv",
				"Channel Id,Channel Url,Channel Title\nUC1,http://www.youtube.com/channel/UC1,A channel\n",
				{ monitorChannels },
			);
			expect(groups.map(({ monitored, entityRef }) => [monitored, entityRef])).toEqual(
				monitorChannels
					? [
							[
								true,
								{
									kind: "resolved",
									externalId: "UC1",
									sourceLabel: "A channel",
									entitySchemaSlug: "person",
									providerSlug: "person.youtube",
								},
							],
						]
					: [],
			);
		}),
	testTimeout,
);

it.live(
	"asks for JSON when the history was exported as HTML",
	() =>
		Effect.gen(function* () {
			const result = yield* Effect.result(collect("history/watch-history.html", "<html></html>"));
			expect(Result.isFailure(result) && result.failure).toMatchObject({
				reason: catalogMessage("import-failure.youtube-html"),
			});
		}),
	testTimeout,
);
