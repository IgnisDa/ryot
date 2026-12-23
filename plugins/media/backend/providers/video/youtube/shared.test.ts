import { describe, expect } from "bun:test";

import { configureApprovedDependencyRuntime } from "@ryot-io/plugin-backend-sdk/dependency-runtime";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { recordedYoutubeClient } from "../../../../tests/backend/recorded-youtube-client";
import { buildVideoDetails, buildVideoSearch, linkedVideoId } from "./shared";

configureApprovedDependencyRuntime((operation) => operation());

const VIDEO_ID = "jNQXAC9IVRw";

const thumbnail = (name: string, width: number, height: number) => ({
	width,
	height,
	url: `https://i.ytimg.com/vi/${VIDEO_ID}/${name}.jpg`,
});

const playerResponse = (listing: Readonly<Record<string, unknown>> = {}) => ({
	playabilityStatus: { status: "UNPLAYABLE" },
	microformat: {
		playerMicroformatRenderer: {
			category: "Education",
			likeCount: "19000000",
			publishDate: "2005-04-23T20:31:52-07:00",
			thumbnail: { thumbnails: [thumbnail("large", 480, 360)] },
			...listing,
		},
	},
	videoDetails: {
		author: "jawed",
		videoId: VIDEO_ID,
		lengthSeconds: "19",
		viewCount: "400000000",
		title: "Me at the zoo",
		keywords: ["zoo", "elephants"],
		channelId: "UC4QobU6STFB0P71PMvOGN5A",
		shortDescription: "Elephants have *long* trunks",
		thumbnail: { thumbnails: [thumbnail("small", 168, 94), thumbnail("medium", 336, 188)] },
	},
});

const missingResponse = { playabilityStatus: { status: "ERROR" } };

const videoRenderer = (videoId: string, title: string, length?: string) => ({
	videoRenderer: {
		videoId,
		title: { runs: [{ text: title }] },
		ownerText: { runs: [{ text: "Channel" }] },
		longBylineText: { runs: [{ text: "Channel" }] },
		thumbnail: { thumbnails: [thumbnail(videoId, 360, 202)] },
		...(length === undefined ? {} : { lengthText: { simpleText: length } }),
	},
});

const lockup = (contentId: string, contentType: string, content: string) => ({
	lockupViewModel: {
		contentId,
		contentType,
		metadata: { lockupMetadataViewModel: { title: { content } } },
	},
});

const searchResponse = {
	contents: {
		twoColumnSearchResultsRenderer: {
			primaryContents: {
				sectionListRenderer: {
					contents: [
						{
							itemSectionRenderer: {
								contents: [
									videoRenderer("aaaaaaaaaaa", "First", "1:32"),
									videoRenderer("bbbbbbbbbbb", "Live now"),
								],
							},
						},
					],
				},
			},
		},
	},
};

describe("video.youtube sandbox script", () => {
	it.each([
		{ videoId: VIDEO_ID, text: `https://www.youtube.com/watch?v=${VIDEO_ID}&t=4s` },
		{ videoId: VIDEO_ID, text: `https://youtu.be/${VIDEO_ID}?si=share` },
		{ videoId: VIDEO_ID, text: `youtube.com/shorts/${VIDEO_ID}` },
		{ videoId: null, text: `https://example.com/watch?v=${VIDEO_ID}` },
		{ videoId: null, text: "https://www.youtube.com/@jawed" },
		{ videoId: null, text: "https://www.youtube.com/watch?v=short" },
		{ videoId: null, text: "elephants" },
	])("reads the video linked by $text", ({ text, videoId }) => {
		expect(linkedVideoId(text)).toBe(videoId);
	});

	it.live(
		"reads a video's facts although YouTube refuses to play it",
		() =>
			Effect.gen(function* () {
				const { client } = yield* recordedYoutubeClient("player", [playerResponse()]);
				const details = yield* buildVideoDetails(client, { level: "base", externalId: VIDEO_ID });
				expect(details).toMatchObject({
					name: "Me at the zoo",
					properties: {
						duration: 19,
						chapters: [],
						publishYear: 2005,
						creatorName: "jawed",
						likeCount: 19_000_000,
						viewCount: 400_000_000,
						publishDate: "2005-04-23",
						tags: ["zoo", "elephants"],
						description: "Elephants have \\*long\\* trunks",
						images: [{ url: thumbnail("large", 480, 360).url }],
						sourceUrl: `https://www.youtube.com/watch?v=${VIDEO_ID}`,
					},
				});
				expect(details.relatedEntityGroups).toMatchObject([
					{
						direction: "incoming",
						relationshipSchemaSlug: "person-to-video",
						entities: [
							{
								name: "jawed",
								providerSlug: "person.youtube",
								externalId: "UC4QobU6STFB0P71PMvOGN5A",
								relationshipProperties: { roleCodes: ["creator"] },
							},
						],
					},
					{ entities: [{ name: "Education" }] },
				]);
			}),
		testTimeout,
	);

	it.live(
		"reads the chapters a description lists",
		() =>
			Effect.gen(function* () {
				const listing =
					"Recorded at 10:30\n0:00 - Gate\n[00:08] Trunks\n0:30 - 1:45 Why clocks show 9:41\n(1:02:15) Way out – part 2";
				const response = playerResponse();
				const { client } = yield* recordedYoutubeClient("player", [
					{ ...response, videoDetails: { ...response.videoDetails, shortDescription: listing } },
				]);
				const details = yield* buildVideoDetails(client, { level: "base", externalId: VIDEO_ID });
				const url = `https://www.youtube.com/watch?v=${VIDEO_ID}`;
				expect(details.properties.chapters).toEqual([
					{ name: "Gate", startSeconds: 0, url: `${url}&t=0s` },
					{ name: "Trunks", startSeconds: 8, url: `${url}&t=8s` },
					{ startSeconds: 30, url: `${url}&t=30s`, name: "Why clocks show 9:41" },
					{ startSeconds: 3735, url: `${url}&t=3735s`, name: "Way out – part 2" },
				]);
			}),
		testTimeout,
	);

	it.live(
		"suggests the related videos, without the playlists between them",
		() =>
			Effect.gen(function* () {
				const results = [
					lockup("aaaaaaaaaaa", "LOCKUP_CONTENT_TYPE_VIDEO", "Elephants"),
					lockup("PLzoo", "LOCKUP_CONTENT_TYPE_PLAYLIST", "Zoo trips"),
					{ continuationItemRenderer: {} },
				];
				const { client } = yield* recordedYoutubeClient(
					["player", "next"],
					[
						playerResponse(),
						{
							contents: {
								twoColumnWatchNextResults: { secondaryResults: { secondaryResults: { results } } },
							},
						},
					],
				);
				const details = yield* buildVideoDetails(client, { level: "full", externalId: VIDEO_ID });
				expect(details.relatedEntityGroups).toContainEqual({
					direction: "outgoing",
					coverage: { status: "complete" },
					synchronization: "authoritative",
					relationshipSchemaSlug: "media-suggestion",
					entities: [
						{ name: "Elephants", externalId: "aaaaaaaaaaa", providerSlug: "video.youtube" },
					],
				});
			}),
		testTimeout,
	);

	it.live(
		"leaves out the length of a stream that is still running",
		() =>
			Effect.gen(function* () {
				const { client } = yield* recordedYoutubeClient("player", [
					playerResponse({ liveBroadcastDetails: { isLiveNow: true } }),
				]);
				const details = yield* buildVideoDetails(client, { level: "base", externalId: VIDEO_ID });
				expect(details.properties.duration).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"fails for a removed video",
		() =>
			Effect.gen(function* () {
				const { client } = yield* recordedYoutubeClient("player", [missingResponse]);
				const error = yield* Effect.flip(
					buildVideoDetails(client, { level: "base", externalId: VIDEO_ID }),
				);
				expect(error.message).toContain("not found");
			}),
		testTimeout,
	);

	it.live(
		"lists search results with their channel and length",
		() =>
			Effect.gen(function* () {
				const { client } = yield* recordedYoutubeClient("search", [searchResponse]);
				const result = yield* buildVideoSearch(client, { page: 1, pageSize: 20, query: "pasta" });
				expect(result.items).toEqual([
					{
						title: "First",
						externalId: "aaaaaaaaaaa",
						metadata: ["Channel", "1:32"],
						imageUrl: thumbnail("aaaaaaaaaaa", 360, 202).url,
					},
					{
						title: "Live now",
						metadata: ["Channel"],
						externalId: "bbbbbbbbbbb",
						imageUrl: thumbnail("bbbbbbbbbbb", 360, 202).url,
					},
				]);
			}),
		testTimeout,
	);

	it.live.each([
		{ response: playerResponse(), expected: ["Me at the zoo"] },
		{ expected: [], response: missingResponse },
	])("looks a pasted link up instead of searching for it", ({ expected, response }) =>
		Effect.gen(function* () {
			const { client } = yield* recordedYoutubeClient("player", [response]);
			const result = yield* buildVideoSearch(client, {
				page: 1,
				pageSize: 20,
				query: `https://youtu.be/${VIDEO_ID}`,
			});
			expect(result).toMatchObject({ details: { nextPage: null, totalItems: expected.length } });
			expect(result.items.map(({ title }) => title)).toEqual(expected);
		}),
	);
});
