import { describe, expect } from "bun:test";

import { configureApprovedDependencyRuntime } from "@ryot-io/plugin-backend-sdk/dependency-runtime";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { TestClock } from "effect/testing";

import { recordedYoutubeClient } from "../../../../tests/backend/recorded-youtube-client";
import { buildChannelDetails, buildChannelSearch, linkedChannel } from "./shared";

configureApprovedDependencyRuntime((operation) => operation());

const CHANNEL_ID = "UC4QobU6STFB0P71PMvOGN5A";

const channelPage = {
	metadata: {
		channelMetadataRenderer: {
			title: "jawed",
			description: "The *first* channel",
			avatar: { thumbnails: [{ width: 900, height: 900, url: "https://yt3.example.test/jawed" }] },
		},
	},
};

const missingPage = {
	alerts: [{ alertRenderer: { type: "ERROR", text: { simpleText: "Does not exist." } } }],
};

const upload = (contentId: string, content: string, age: string, length: string) => ({
	lockupViewModel: {
		contentId,
		contentType: "LOCKUP_CONTENT_TYPE_VIDEO",
		contentImage: {
			thumbnailViewModel: {
				overlays: [
					{
						thumbnailBottomOverlayViewModel: {
							badges: [{ thumbnailBadgeViewModel: { text: length } }],
						},
					},
				],
			},
		},
		metadata: {
			lockupMetadataViewModel: {
				title: { content },
				metadata: {
					contentMetadataViewModel: {
						metadataRows: [
							{ metadataParts: [{ text: { content: "9M views" } }, { text: { content: age } }] },
						],
					},
				},
			},
		},
	},
});

const uploadsPage = (contents: readonly unknown[]) => ({
	contents: {
		twoColumnBrowseResultsRenderer: {
			tabs: [
				{
					tabRenderer: {
						content: { sectionListRenderer: { contents: [{ itemSectionRenderer: { contents } }] } },
					},
				},
			],
		},
	},
});

describe("person.youtube sandbox script", () => {
	it.each([
		{ text: "@jawed", expected: { address: "https://www.youtube.com/@jawed" } },
		{ expected: { id: CHANNEL_ID }, text: `youtube.com/channel/${CHANNEL_ID}/videos` },
		{
			text: "https://m.youtube.com/@jawed/videos?si=share",
			expected: { address: "https://www.youtube.com/@jawed" },
		},
		{
			text: "https://www.youtube.com/user/jawed",
			expected: { address: "https://www.youtube.com/user/jawed" },
		},
		{ expected: null, text: "https://example.com/@jawed" },
		{ expected: null, text: "https://www.youtube.com/watch?v=jNQXAC9IVRw" },
		{ text: "jawed", expected: null },
	])("reads the channel linked by $text", ({ text, expected }) => {
		expect(linkedChannel(text)).toEqual(expected);
	});

	it.effect(
		"lists a channel's latest uploads with the day each came out",
		() =>
			Effect.gen(function* () {
				yield* TestClock.setTime(Date.UTC(2026, 0, 10, 12));
				const { client, requests } = yield* recordedYoutubeClient("browse", [
					channelPage,
					uploadsPage([
						upload("aaaaaaaaaaa", "Elephants", "3 hours ago", "1:02:15"),
						upload("bbbbbbbbbbb", "Zoo", "2 weeks ago", "LIVE"),
						{ continuationItemRenderer: {} },
					]),
				]);
				const details = yield* buildChannelDetails(client, {
					level: "full",
					externalId: CHANNEL_ID,
				});
				expect(requests[1]?.body).toMatchObject({ browseId: "VLUULF4QobU6STFB0P71PMvOGN5A" });
				expect(details).toMatchObject({
					name: "jawed",
					properties: {
						description: "The \\*first\\* channel",
						sourceUrl: `https://www.youtube.com/channel/${CHANNEL_ID}`,
						images: [{ purpose: "profile", url: "https://yt3.example.test/jawed" }],
					},
				});
				expect(details.relatedEntityGroups).toMatchObject([
					{
						direction: "outgoing",
						synchronization: "additive",
						relationshipSchemaSlug: "person-to-video",
						entities: [
							{
								name: "Elephants",
								externalId: "aaaaaaaaaaa",
								providerSlug: "video.youtube",
								relationshipProperties: { roleCodes: ["creator"] },
								properties: {
									duration: 3735,
									publishYear: 2026,
									creatorName: "jawed",
									publishDate: "2026-01-10",
								},
							},
							{
								name: "Zoo",
								properties: { publishYear: 2025, creatorName: "jawed", publishDate: "2025-12-27" },
							},
						],
					},
				]);
			}),
		testTimeout,
	);

	it.live(
		"reads a channel that has no uploads",
		() =>
			Effect.gen(function* () {
				const { client } = yield* recordedYoutubeClient("browse", [channelPage, missingPage]);
				const details = yield* buildChannelDetails(client, {
					level: "full",
					externalId: CHANNEL_ID,
				});
				expect(details.relatedEntityGroups).toMatchObject([{ entities: [] }]);
			}),
		testTimeout,
	);

	it.live(
		"fails for a removed channel",
		() =>
			Effect.gen(function* () {
				const { client } = yield* recordedYoutubeClient("browse", [missingPage]);
				const error = yield* Effect.flip(
					buildChannelDetails(client, { level: "base", externalId: CHANNEL_ID }),
				);
				expect(error.message).toContain("not found");
			}),
		testTimeout,
	);

	it.live(
		"looks a handle up instead of searching for it",
		() =>
			Effect.gen(function* () {
				const { client } = yield* recordedYoutubeClient(
					["navigation/resolve_url", "browse"],
					[{ endpoint: { browseEndpoint: { browseId: CHANNEL_ID } } }, channelPage],
				);
				const result = yield* buildChannelSearch(client, {
					page: 1,
					pageSize: 20,
					query: "@jawed",
				});
				expect(result).toEqual({
					details: { totalItems: 1, nextPage: null },
					items: [
						{ title: "jawed", externalId: CHANNEL_ID, imageUrl: "https://yt3.example.test/jawed" },
					],
				});
			}),
		testTimeout,
	);
});
