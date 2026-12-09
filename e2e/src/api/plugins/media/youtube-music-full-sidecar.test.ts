import { providerOperationScriptSlug } from "@ryot-io/contract/modules/plugins/provider-inputs";
import { startFakeHttpServerScoped } from "@ryot-io/testing/fake-http-server";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";

import {
	createAuthenticatedClient,
	enqueueSandboxScript,
	installTestPluginBundle,
	pollSandboxResult,
	requireCompletedSandboxValue,
	uninstallTestPlugin,
} from "~/fixtures/kernel";
import { manifestText } from "~/fixtures/kernel/manifest-text";
import { requirePresent } from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";

const text = (value: string) => ({ runs: [{ text: value }] });

const songSearchResponse = {
	contents: {
		tabbedSearchResultsRenderer: {
			tabs: [
				{
					tabRenderer: {
						selected: true,
						content: {
							sectionListRenderer: {
								contents: [
									{
										musicShelfRenderer: {
											title: text("Results"),
											contents: [
												{
													musicResponsiveListItemRenderer: {
														playlistItemData: { videoId: "track" },
														thumbnail: {
															musicThumbnailRenderer: {
																thumbnail: {
																	thumbnails: [
																		{
																			width: 600,
																			height: 600,
																			url: "https://example.com/cover.jpg",
																		},
																	],
																},
															},
														},
														flexColumns: [
															{
																musicResponsiveListItemFlexColumnRenderer: {
																	text: {
																		runs: [
																			{
																				text: "Track",
																				navigationEndpoint: {
																					watchEndpoint: {
																						videoId: "track",
																						watchEndpointMusicSupportedConfigs: {
																							watchEndpointMusicConfig: {
																								musicVideoType: "MUSIC_VIDEO_TYPE_ATV",
																							},
																						},
																					},
																				},
																			},
																		],
																	},
																},
															},
															{ musicResponsiveListItemFlexColumnRenderer: { text: text("3:21") } },
														],
													},
												},
											],
										},
									},
								],
							},
						},
					},
				},
			],
		},
	},
};

const providerSource = (input: {
	readonly slug: string;
	readonly baseUrl: string;
	readonly entitySchema: string;
}) => `
import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineProvider } from "@ryot-io/plugin-backend-sdk/provider";
import { createYoutubeMusicClient } from "@ryot-io/plugin-backend-sdk/youtubei";

const SearchShelves = Schema.Struct({
  contents: Schema.optional(Schema.Array(Schema.Struct({
    contents: Schema.optional(Schema.Array(Schema.Struct({
      id: Schema.optional(Schema.String),
      title: Schema.optional(Schema.String),
    }))),
  }))),
});

export default defineProvider({
  slug: ${JSON.stringify(input.slug)},
  entitySchema: ${JSON.stringify(input.entitySchema)},
  name: { key: "youtube-music.name" },
  information: { source: "e2e" },
  operations: {
  details: () => Effect.succeed({ name: "Track", properties: {} }),
  search: (input, host) => Effect.gen(function* () {
    const clientHost: Pick<ScriptHost, "httpCall"> = {
      httpCall: (method, url, options) =>
        host.httpCall(method, ${JSON.stringify(input.baseUrl)} + new URL(url).pathname, options),
    };
    const client = yield* createYoutubeMusicClient(clientHost, undefined, {
      retrievePlayer: false,
      retrieveInnertubeConfig: false,
    });
    const results = yield* Effect.tryPromise(() => client.music.search(input.query, { type: "song" }));
    const shelves = (yield* Schema.decodeUnknownEffect(SearchShelves)(results)).contents ?? [];
    const items = shelves
      .flatMap((shelf) => shelf.contents ?? [])
      .flatMap((track) => (track.id ? [{ externalId: track.id, title: track.title ?? track.id }] : []));
    return { items, details: { nextPage: null, totalItems: items.length } };
  }),
  },
});
`;

describe("YouTube Music on the full sidecar", () => {
	it.live("youtube_music_provider_runs_on_full_sidecar", () =>
		Effect.gen(function* () {
			const http = yield* startFakeHttpServerScoped(() => Response.json(songSearchResponse));
			const providerSlug = `e2e-youtube-music-${yield* randomUuid}`;
			const schemaSlug = `e2e-youtube-music-${yield* randomUuid}`;
			const entry = `backend/providers/${providerSlug}/provider.sandbox.ts`;
			const plugin = yield* Effect.acquireRelease(
				installTestPluginBundle({
					scope: "system",
					httpOrigins: [new URL(http.url).origin],
					files: {
						[entry]: providerSource({
							baseUrl: http.url,
							slug: providerSlug,
							entitySchema: schemaSlug,
						}),
					},
					httpRateLimits: [
						{
							requests: 10,
							intervalMs: 1_000,
							origins: [new URL(http.url).origin],
							key: `e2e.youtube-music.${yield* randomUuid}`,
						},
					],
					providers: [
						{
							slug: providerSlug,
							information: { source: "e2e" },
							rootEntitySchemaSlug: schemaSlug,
							name: manifestText("YouTube Music"),
						},
					],
					entitySchemas: [
						{
							icon: "file",
							slug: schemaSlug,
							eventSchemas: [],
							name: manifestText("Track"),
							propertiesSchema: { fields: {} },
						},
					],
					scripts: [
						{
							entry,
							kind: "provider",
							slug: providerSlug,
							name: providerSlug,
							capabilities: ["httpCall"],
							requiredPluginConfigKeys: [],
							providerOperations: ["details", "search"],
						},
					],
				}),
				uninstallTestPlugin,
			);
			const { userId } = yield* createAuthenticatedClient();
			const { jobId } = yield* enqueueSandboxScript(userId, {
				lane: "interactive",
				context: { operation: "search", input: { page: 1, pageSize: 20, query: "track" } },
				scriptId: requirePresent(
					plugin.scriptIds[providerOperationScriptSlug(providerSlug, "search")],
					"provider search script",
				),
			});

			const value = requireCompletedSandboxValue(
				yield* pollSandboxResult(userId, jobId),
				"YouTube Music search",
			);
			expect(value).toEqual({
				details: { totalItems: 1, nextPage: null },
				items: [{ title: "Track", externalId: "track" }],
			});
			expect(http.requests.map(({ path }) => path)).toEqual(["/youtubei/v1/search"]);
		}),
	);
});
