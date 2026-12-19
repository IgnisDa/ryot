import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { mediaFailureMessage } from "../../../lib/error-message";
import provider from "./provider.sandbox";

type ItunesHost = Pick<ScriptHost, "httpCall">;
const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });
const makeHost = (httpCall: ItunesHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, { httpCall });
const execution = { metadata: {}, sandboxScriptId: "script_test" };
describe("podcast.itunes sandbox script", () => {
	it("normalizes podcast and episode descriptions during population", () => {
		const host = makeHost((_method, url) =>
			httpSuccess({
				results: url.includes("entity=podcastEpisode")
					? [
							{
								trackId: 55,
								trackName: "Episode",
								releaseDate: "2020-01-01T00:00:00Z",
								description: '<p>Episode <em>notes</em> <a href="/more">more</a></p>',
							},
						]
					: [{ collectionName: "Podcast", description: "<p>Show <strong>summary</strong></p>" }],
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "p1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.properties).toMatchObject({ description: "Show **summary**" });
					expect(result.childEntities).toMatchObject([
						{
							properties: {
								description: "Episode *notes* [more](https://podcasts.apple.com/more)",
							},
						},
					]);
				}),
			),
		);
	});
	it("returns a base podcast with its episodes", () => {
		const host = makeHost((_method, url) =>
			httpSuccess({
				results: url.includes("entity=podcastEpisode")
					? [{ trackId: 55, trackName: "Episode", releaseDate: "2020-01-01T00:00:00Z" }]
					: [{ trackCount: 1, collectionName: "Podcast" }],
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ level: "base", externalId: "p1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.childEntities).toMatchObject([{ name: "Episode", externalId: "55" }]);
				}),
			),
		);
	});

	it.each(["podcast", "podcast-episode"])(
		"normalizes the translated %s description",
		(entitySchemaSlug) => {
			const host = makeHost(() =>
				httpSuccess({
					results: [
						{
							trackId: 55,
							trackName: "Episode",
							collectionName: "Podcast",
							description: "<p>Translated <strong>summary</strong></p>\n\n*More*",
						},
					],
				}),
			);
			return Effect.runPromise(
				runSandboxTestScript(
					providerTestOperation("translate", provider.operations.translate),
					{
						language: "ja",
						name: "Episode",
						externalId: "55",
						entitySchemaSlug,
						properties: { parentPodcastExternalId: "p1" },
					},
					host,
					execution,
				).pipe(
					Effect.map((result) => {
						expect(result.properties?.["description"]).toBe("Translated **summary**\n\n*More*");
					}),
				),
			);
		},
	);
	it("maps search hits, drops entries missing id or title and paginates", () => {
		const host = makeHost((_method, url) => {
			const requestUrl = new URL(url);
			expect(requestUrl.host).toBe("itunes.apple.com");
			expect(requestUrl.pathname).toBe("/search");
			return httpSuccess({
				results: [
					{
						collectionId: 111,
						collectionName: "First Show",
						releaseDate: "2021-06-01T00:00:00Z",
						artworkUrl600: "https://img/600.jpg",
					},
					{ collectionId: 222, collectionName: "" },
				],
			});
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 1, pageSize: 2, query: "tech" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.items).toEqual([
						{
							metadata: [2021],
							externalId: "111",
							title: "First Show",
							imageUrl: "https://img/600.jpg",
						},
					]);
					expect(result.details).toEqual({ nextPage: 2 });
					return undefined;
				}),
			),
		);
	});
	it("paginates a full response and reports the exact total when the next request is short", () => {
		const limits: Array<null | string> = [];
		const host = makeHost((_method, url) => {
			const requestUrl = new URL(url);
			const limit = requestUrl.searchParams.get("limit");
			limits.push(limit);
			const ids = limit === "2" ? ["1", "2"] : ["1", "2", "3"];
			return httpSuccess({
				results: ids.map((collectionId) => ({
					collectionId,
					collectionName: `Podcast ${collectionId}`,
				})),
			});
		});
		return Effect.runPromise(
			Effect.gen(function* () {
				const first = yield* runSandboxTestScript(
					providerTestOperation("search", provider.operations.search),
					{ page: 1, pageSize: 2, query: "news" },
					host,
					execution,
				);
				const second = yield* runSandboxTestScript(
					providerTestOperation("search", provider.operations.search),
					{ page: 2, pageSize: 2, query: "news" },
					host,
					execution,
				);
				expect(first.items.map(({ externalId }) => externalId)).toEqual(["1", "2"]);
				expect(first.details).toEqual({ nextPage: 2 });
				expect(second.items.map(({ externalId }) => externalId)).toEqual(["3"]);
				expect(second.details).toEqual({ totalItems: 3, nextPage: null });
				expect(limits).toEqual(["2", "4"]);
			}),
		);
	});
	it("fails when the returned episode inventory is shorter than iTunes trackCount", () => {
		const episodes = Array.from({ length: 200 }, (_, index) => ({
			trackId: index + 1,
			trackName: `Episode ${index + 1}`,
			releaseDate: "2024-01-01T00:00:00Z",
		}));
		const host = makeHost((_method, url) =>
			httpSuccess(
				url.includes("entity=podcastEpisode")
					? { results: episodes }
					: { results: [{ trackCount: 766, collectionName: "Sleep With Me" }] },
			),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "740675898" },
				host,
				execution,
			).pipe(
				Effect.flip,
				Effect.map((error) =>
					expect(mediaFailureMessage(error)).toContain(
						"iTunes episode inventory is incomplete: expected 766 unique episodes, received 200",
					),
				),
			),
		);
	});
	it("counts unique valid episode IDs against the known total", () => {
		const host = makeHost((_method, url) =>
			httpSuccess(
				url.includes("entity=podcastEpisode")
					? {
							results: [
								{ trackId: 1, trackName: "Repeated episode", releaseDate: "2024-01-01T00:00:00Z" },
								{ trackId: 1, trackName: "Repeated episode", releaseDate: "2024-01-01T00:00:00Z" },
							],
						}
					: { results: [{ trackCount: 2, collectionName: "Podcast" }] },
			),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "p1" },
				host,
				execution,
			).pipe(
				Effect.flip,
				Effect.map((error) =>
					expect(mediaFailureMessage(error)).toContain(
						"iTunes episode inventory is incomplete: expected 2 unique episodes, received 1",
					),
				),
			),
		);
	});
	it("fails when an unknown episode total reaches the 200-episode source limit", () => {
		const episodeLimits: Array<null | string> = [];
		const host = makeHost((_method, url) => {
			const requestUrl = new URL(url);
			if (requestUrl.searchParams.get("entity") === "podcastEpisode") {
				episodeLimits.push(requestUrl.searchParams.get("limit"));
				return httpSuccess({
					results: Array.from({ length: 200 }, (_, index) => ({
						trackId: index + 1,
						trackName: `Episode ${index + 1}`,
						releaseDate: "2024-01-01T00:00:00Z",
					})),
				});
			}
			return httpSuccess({ results: [{ collectionName: "Podcast" }] });
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "p1" },
				host,
				execution,
			).pipe(
				Effect.flip,
				Effect.map((error) => {
					expect(mediaFailureMessage(error)).toContain(
						"iTunes episode inventory is incomplete: unknown total reached the 200-episode source limit",
					);
					expect(episodeLimits).toEqual(["200"]);
				}),
			),
		);
	});
	it("stops at the 200-result source ceiling without reporting an exact total", () => {
		const limits: Array<null | string> = [];
		const host = makeHost((_method, url) => {
			const limit = new URL(url).searchParams.get("limit");
			limits.push(limit);
			return httpSuccess({
				results: Array.from({ length: 200 }, (_, index) => ({
					collectionId: index + 1,
					collectionName: `Podcast ${index + 1}`,
				})),
			});
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 100, pageSize: 2, query: "news" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.items.map(({ externalId }) => externalId)).toEqual(["199", "200"]);
					expect(result.details).toEqual({ nextPage: null });
					expect(limits).toEqual(["200"]);
				}),
			),
		);
	});
	it("numbers episodes by ascending publish date and converts runtime to minutes", () => {
		const host = makeHost((_method, requestUrl) => {
			if (requestUrl.includes("entity=podcastEpisode")) {
				return httpSuccess({
					results: [
						{
							trackId: 20,
							trackTimeMillis: 1800000,
							trackName: "Later Episode",
							releaseDate: "2020-01-02T00:00:00Z",
							artworkUrl600: "https://img/ep20.jpg",
						},
						{
							trackId: 10,
							trackTimeMillis: 600000,
							trackName: "Earlier Episode",
							releaseDate: "2020-01-01T14:30:00+01:00",
						},
					],
				});
			}
			return httpSuccess({
				results: [
					{
						trackCount: 2,
						description: "A show.",
						artistName: "Some Artist",
						collectionName: "The Podcast",
						releaseDate: "2020-01-01T00:00:00Z",
						artworkUrl600: "https://img/cover.jpg",
						genres: ["Technology", { name: "News" }],
					},
				],
			});
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "p1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("The Podcast");
					expect(result.expectedChildEntitySchemaSlug).toBe("podcast-episode");
					expect(result.childEntities).toEqual([
						{
							assets: [],
							externalId: "10",
							name: "Earlier Episode",
							entitySchemaSlug: "podcast-episode",
							properties: {
								runtime: 10,
								episodeNumber: 1,
								description: null,
								publishDate: "2020-01-01",
								primaryArtworkSourceId: null,
								parentPodcastExternalId: "p1",
								airingAt: "2020-01-01T13:30:00.000Z",
							},
						},
						{
							externalId: "20",
							name: "Later Episode",
							entitySchemaSlug: "podcast-episode",
							assets: [
								{
									type: "remote",
									purpose: "cover",
									url: "https://img/ep20.jpg",
									sourceId: "https://img/ep20.jpg",
								},
							],
							properties: {
								runtime: 30,
								episodeNumber: 2,
								description: null,
								publishDate: "2020-01-02",
								parentPodcastExternalId: "p1",
								airingAt: "2020-01-02T00:00:00.000Z",
								primaryArtworkSourceId: "https://img/ep20.jpg",
							},
						},
					]);
					expect(result.properties).toMatchObject({
						totalEpisodes: 2,
						publishYear: 2020,
						unlinkedCreators: [{ roleCode: "artist", name: "Some Artist" }],
						sourceUrl: "https://podcasts.apple.com/us/podcast/the-podcast/idp1",
					});
					expect(result.relatedEntityGroups).toEqual([
						{
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "podcast-to-genre",
							entities: [
								{
									name: "Technology",
									externalId: "technology",
									providerSlug: "genre.media-catalog",
								},
								{ name: "News", externalId: "news", providerSlug: "genre.media-catalog" },
							],
						},
					]);
					return undefined;
				}),
			),
		);
	});
	it.each([
		["en-GB", "en_us"],
		["ja-JP", "ja_jp"],
	])("translates a podcast entity using the requested locale %s", (language, providerLanguage) => {
		const requests: URL[] = [];
		const host = makeHost((_method, url) => {
			requests.push(new URL(url));
			return httpSuccess({
				results: [{ collectionName: "Translated", description: "Translated description" }],
			});
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("translate", provider.operations.translate),
				{
					language,
					properties: {},
					name: "Podcast",
					externalId: "p1",
					entitySchemaSlug: "podcast",
				},
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result).toEqual({
						name: "Translated",
						properties: { description: "Translated description" },
					});
					expect(requests.map((url) => url.searchParams.get("lang"))).toEqual([providerLanguage]);
					return undefined;
				}),
			),
		);
	});
	it.each(["fr", "de", "es-ES", "pt-BR", "pt-PT", "zh-Hans"])(
		"keeps canonical content for unsupported iTunes response language %s",
		(language) => {
			const requests: string[] = [];
			const host = makeHost((_method, url) => {
				requests.push(url);
				return httpSuccess({ results: [] });
			});
			return Effect.runPromise(
				runSandboxTestScript(
					providerTestOperation("translate", provider.operations.translate),
					{
						language,
						properties: {},
						name: "Podcast",
						externalId: "p1",
						entitySchemaSlug: "podcast",
					},
					host,
					execution,
				).pipe(
					Effect.map((result) => {
						expect(result).toEqual({});
						expect(requests).toEqual([]);
					}),
				),
			);
		},
	);
	it("translates a podcast episode by locating its feed GUID in the parent lookup", () => {
		const host = makeHost(() =>
			httpSuccess({
				results: [
					{ collectionName: "Parent" },
					{
						trackId: 55,
						episodeGuid: "guid-55",
						trackName: "Episode Title",
						description: "Episode overview",
					},
				],
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("translate", provider.operations.translate),
				{
					name: "Episode",
					language: "ja-JP",
					externalId: "guid-55",
					entitySchemaSlug: "podcast-episode",
					properties: { parentPodcastExternalId: "p1" },
				},
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result).toEqual({
						name: "Episode Title",
						properties: { description: "Episode overview" },
					});
					return undefined;
				}),
			),
		);
	});

	it("keeps an episode Apple no longer lists untranslated", () =>
		Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("translate", provider.operations.translate),
				{
					language: "ja-JP",
					name: "Old episode",
					externalId: "guid-1",
					entitySchemaSlug: "podcast-episode",
					properties: { parentPodcastExternalId: "p1" },
				},
				makeHost(() => httpSuccess({ results: [{ collectionName: "Parent" }] })),
				execution,
			).pipe(Effect.map((result) => expect(result).toEqual({}))),
		));

	it("reads every episode from the podcast's own feed", () => {
		const requests: string[] = [];
		const host = makeHost((_method, url) => {
			requests.push(url);
			return url === "https://feeds.example.com/show.xml"
				? Effect.succeed({
						status: 200,
						headers: {},
						body: `<?xml version="1.0"?>
<rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel>
<item>
	<guid isPermaLink="false">guid-2</guid>
	<title>Second &amp; last</title>
	<pubDate>Tue, 02 Jan 2024 05:00:00 +0000</pubDate>
	<itunes:duration>1:02:30</itunes:duration>
	<itunes:image href="https://images.example.com/2.jpg"/>
	<content:encoded><![CDATA[<p>Show <strong>notes</strong></p>]]></content:encoded>
</item>
<item>
	<guid>guid-1</guid>
	<title>First</title>
	<pubDate>Mon, 01 Jan 2024 05:00:00 GMT</pubDate>
	<itunes:duration>600</itunes:duration>
	<description>Plain notes</description>
</item>
</channel>
</rss>`,
					})
				: httpSuccess({
						results: [
							{
								trackCount: 900,
								collectionName: "Podcast",
								feedUrl: "https://feeds.example.com/show.xml",
							},
						],
					});
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "p1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.properties).toMatchObject({ totalEpisodes: 2 });
					expect(result.childEntities).toMatchObject([
						{
							name: "First",
							externalId: "guid-1",
							properties: {
								runtime: 10,
								episodeNumber: 1,
								publishDate: "2024-01-01",
								description: "Plain notes",
								airingAt: "2024-01-01T05:00:00.000Z",
							},
						},
						{
							externalId: "guid-2",
							name: "Second & last",
							properties: {
								runtime: 62,
								episodeNumber: 2,
								description: "Show **notes**",
								primaryArtworkSourceId: "https://images.example.com/2.jpg",
							},
						},
					]);
					expect(requests.some((url) => url.includes("entity=podcastEpisode"))).toBe(false);
				}),
			),
		);
	});

	it("refuses a feed that lists no episodes for a podcast that has some", () =>
		Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "p1" },
				makeHost((_method, url) =>
					url.startsWith("https://feeds.example.com")
						? Effect.succeed({ status: 200, headers: {}, body: "<html><body>Moved</body></html>" })
						: httpSuccess({
								results: [
									{
										trackCount: 3,
										collectionName: "Podcast",
										feedUrl: "https://feeds.example.com/show.xml",
									},
								],
							}),
				),
				execution,
			).pipe(
				Effect.flip,
				Effect.map((error) =>
					expect(mediaFailureMessage(error)).toContain("Podcast feed lists no episodes"),
				),
			),
		));
});
