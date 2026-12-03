import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-app/plugin-backend-sdk/testing";

import { mediaFailureMessage } from "../../../lib/error-message";
import provider from "./provider.sandbox";

type ListennotesHost = Pick<
	ScriptHost,
	"httpCall" | "getCachedValue" | "setCachedValue" | "getPluginConfig"
>;

const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });

const makeHost = (
	httpCall: ListennotesHost["httpCall"],
	overrides: Partial<ListennotesHost> = {},
) =>
	defineSandboxTestHost(provider.manifest, {
		httpCall,
		getCachedValue: () => Effect.succeed(null),
		setCachedValue: () => Effect.succeed(null),
		getPluginConfig: ({ required: keys = [] }) =>
			Effect.succeed(Object.fromEntries(keys.map((key) => [key, "listen-key"]))),
		...overrides,
	});

const execution = { metadata: {}, sandboxScriptId: "script_test" };

describe("podcast.listennotes sandbox script", () => {
	it("normalizes podcast and paged episode HTML descriptions", () => {
		const host = makeHost((_method, url) => {
			if (url.includes("/recommendations")) {
				return httpSuccess({ recommendations: [] });
			}
			if (url.includes("/genres")) {
				return httpSuccess({ genres: [] });
			}
			const secondPage = new URL(url).searchParams.get("next_episode_pub_date") === "2";
			return httpSuccess({
				title: "Podcast",
				total_episodes: 2,
				next_episode_pub_date: 2,
				description: "<p>Show <strong>summary</strong></p>",
				episodes: [
					{
						title: "Episode",
						pub_date_ms: 1577836800000,
						id: secondPage ? "e2" : "e1",
						description: secondPage
							? "*Markdown* notes"
							: '<p>HTML <em>notes</em> <a href="/more">more</a></p>',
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
					expect(result.properties).toMatchObject({ description: "Show **summary**" });
					expect(result.childEntities).toMatchObject([
						{
							properties: { description: "HTML *notes* [more](https://www.listennotes.com/more)" },
						},
						{ properties: { description: "*Markdown* notes" } },
					]);
				}),
			),
		);
	});

	it("fails when the genre taxonomy is unavailable", () => {
		const host = makeHost((_method, requestUrl) => {
			expect(requestUrl).toContain("/genres");
			return httpSuccess({ genres: null });
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "pod-1" },
				host,
				execution,
			).pipe(
				Effect.flip,
				Effect.map((error) =>
					expect(mediaFailureMessage(error)).toContain("Listen Notes genres must be an array"),
				),
			),
		);
	});

	it("returns base podcast metadata without episode pages or recommendations", () => {
		const requests: URL[] = [];
		const host = makeHost(
			(_method, url) => {
				requests.push(new URL(url));
				return httpSuccess({
					genre_ids: [67],
					title: "Podcast",
					description: "A show.",
					next_episode_pub_date: 2,
				});
			},
			{ getCachedValue: () => Effect.succeed({ "67": "Comedy" }) },
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ level: "base", externalId: "pod-1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("Podcast");
					expect(result.properties).toMatchObject({
						description: "A show.",
						sourceUrl: "https://www.listennotes.com/podcasts/Podcast-pod-1",
					});
					expect(result.properties).not.toHaveProperty("totalEpisodes");
					expect(result.relatedEntityGroups).toEqual([
						{
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "podcast-to-genre",
							entities: [
								{ name: "Comedy", externalId: "comedy", providerSlug: "genre.media-catalog" },
							],
						},
					]);
					expect(result).not.toHaveProperty("childEntities");
					expect(result).not.toHaveProperty("expectedChildEntitySchemaSlug");
					expect(
						requests.map(({ pathname, searchParams }) => [
							pathname,
							searchParams.get("next_episode_pub_date"),
						]),
					).toEqual([["/api/v2/podcasts/pod-1", "null"]]);
					return undefined;
				}),
			),
		);
	});

	it("loads the API key and sends it in the Listen Notes auth header", () => {
		const configKeys: string[] = [];
		const host = defineSandboxTestHost(provider.manifest, {
			getCachedValue: () => Effect.succeed(null),
			setCachedValue: () => Effect.succeed(null),
			getPluginConfig: ({ required: keys = [] }) => {
				configKeys.push(...keys);
				return Effect.succeed(Object.fromEntries(keys.map((key) => [key, "listen-key"])));
			},
			httpCall: (_method, url, options) => {
				const requestUrl = new URL(url);
				expect(requestUrl.host).toBe("listen-api.listennotes.com");
				expect(requestUrl.pathname).toBe("/api/v2/search");
				expect(options?.headers).toEqual({ "X-ListenAPI-Key": "listen-key" });
				return httpSuccess({ total: 0, results: [], next_offset: null });
			},
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 1, pageSize: 20, query: "news" },
				host,
				execution,
			).pipe(
				Effect.map(() => {
					expect(configKeys).toEqual(["listennotesApiKey"]);
					return undefined;
				}),
			),
		);
	});

	it("maps search hits and derives nextPage from next_offset", () => {
		const host = makeHost(() =>
			httpSuccess({
				total: 42,
				next_offset: 20,
				results: [
					{
						id: "abc",
						image: "https://img/a.jpg",
						title_original: "A Podcast",
						earliest_pub_date_ms: 1577836800000,
					},
					{ id: "", title: "No Id" },
				],
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 1, pageSize: 20, query: "news" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.items).toEqual([
						{
							metadata: [2020],
							externalId: "abc",
							title: "A Podcast",
							imageUrl: "https://img/a.jpg",
						},
					]);
					expect(result.details).toEqual({ nextPage: 2, totalItems: 42 });
					return undefined;
				}),
			),
		);
	});

	it("fails a known episode inventory when its first page has no cursor", () => {
		const host = makeHost((_method, url) =>
			url.endsWith("/genres")
				? httpSuccess({ genres: [] })
				: httpSuccess({
						title: "Podcast",
						total_episodes: 3,
						episodes: [{ id: "e1", title: "Episode 1", pub_date_ms: 1577836800000 }],
					}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "pod-1" },
				host,
				execution,
			).pipe(
				Effect.flip,
				Effect.map((error) =>
					expect(mediaFailureMessage(error)).toContain(
						"Listen Notes episode inventory is incomplete: expected 3 episodes, received 1",
					),
				),
			),
		);
	});

	it("fails a known episode inventory when the cursor repeats", () => {
		const host = makeHost((_method, url) => {
			if (url.endsWith("/genres")) {
				return httpSuccess({ genres: [] });
			}
			const cursor = new URL(url).searchParams.get("next_episode_pub_date");
			return httpSuccess({
				title: "Podcast",
				next_episode_pub_date: 2,
				total_episodes: cursor === "null" ? 3 : undefined,
				episodes: [
					{
						id: cursor === "null" ? "e1" : "e2",
						title: cursor === "null" ? "Episode 1" : "Episode 2",
						pub_date_ms: cursor === "null" ? 1577836800000 : 1577923200000,
					},
				],
			});
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "pod-1" },
				host,
				execution,
			).pipe(
				Effect.flip,
				Effect.map((error) =>
					expect(mediaFailureMessage(error)).toContain(
						"Listen Notes episode inventory is incomplete: cursor repeated after 2 unique episodes",
					),
				),
			),
		);
	});

	it("fails a known episode inventory when the next page is empty", () => {
		const host = makeHost((_method, url) => {
			if (url.endsWith("/genres")) {
				return httpSuccess({ genres: [] });
			}
			const cursor = new URL(url).searchParams.get("next_episode_pub_date");
			return httpSuccess({
				title: "Podcast",
				next_episode_pub_date: cursor === "null" ? 2 : 3,
				total_episodes: cursor === "null" ? 3 : undefined,
				episodes:
					cursor === "null" ? [{ id: "e1", title: "Episode 1", pub_date_ms: 1577836800000 }] : [],
			});
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "pod-1" },
				host,
				execution,
			).pipe(
				Effect.flip,
				Effect.map((error) =>
					expect(mediaFailureMessage(error)).toContain(
						"Listen Notes episode inventory is incomplete: expected 3 episodes, received 1",
					),
				),
			),
		);
	});

	it("follows valid episode cursors when the total is unknown", () => {
		const cursors: Array<null | string> = [];
		const host = makeHost(
			(_method, url) => {
				if (url.endsWith("/recommendations")) {
					return httpSuccess({ recommendations: [] });
				}
				if (url.endsWith("/genres")) {
					return httpSuccess({ genres: [] });
				}
				const cursor = new URL(url).searchParams.get("next_episode_pub_date");
				cursors.push(cursor);
				return httpSuccess({
					title: "Podcast",
					next_episode_pub_date: cursor === "null" ? 2 : undefined,
					episodes: [
						{
							id: cursor === "null" ? "e1" : "e2",
							title: cursor === "null" ? "Episode 1" : "Episode 2",
							pub_date_ms: cursor === "null" ? 1577836800000 : 1577923200000,
						},
					],
				});
			},
			{ getCachedValue: () => Effect.succeed({}) },
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "pod-1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(cursors).toEqual(["null", "2"]);
					expect(result.childEntities?.map(({ externalId }) => externalId)).toEqual(["e1", "e2"]);
					expect(result.properties).toMatchObject({ totalEpisodes: 2 });
				}),
			),
		);
	});

	it("reads the cached genre map and remaps recommendations into a media-suggestion group", () => {
		const host = makeHost(
			(_method, requestUrl) => {
				if (requestUrl.includes("/recommendations")) {
					return httpSuccess({
						recommendations: [
							{ id: "rec-1", title: "Recommended One", thumbnail: "https://img/rec1.jpg" },
							{ id: "", title: "Dropped" },
						],
					});
				}
				return httpSuccess({
					listen_score: 62,
					total_episodes: 1,
					title: "My Podcast",
					genre_ids: [67, 999],
					explicit_content: true,
					publisher: "Acme Media",
					description: "A great show.",
					image: "https://img/cover.jpg",
					earliest_pub_date_ms: 1577836800000,
					next_episode_pub_date: 1577836800000,
					episodes: [
						{
							id: "ep-1",
							title: "Episode One",
							audio_length_sec: 3600,
							pub_date_ms: 1577836800000,
							description: "First episode.",
							thumbnail: "https://img/ep1.jpg",
						},
					],
				});
			},
			{ getCachedValue: () => Effect.succeed({ "67": "Comedy" }) },
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "pod-1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("My Podcast");
					expect(result.expectedChildEntitySchemaSlug).toBe("podcast-episode");
					expect(result.childEntities).toEqual([
						{
							externalId: "ep-1",
							name: "Episode One",
							entitySchemaSlug: "podcast-episode",
							assets: [
								{
									type: "remote",
									purpose: "cover",
									url: "https://img/ep1.jpg",
									sourceId: "https://img/ep1.jpg",
								},
							],
							properties: {
								runtime: 60,
								episodeNumber: 1,
								publishDate: "2020-01-01",
								description: "First episode.",
								airingAt: "2020-01-01T00:00:00.000Z",
								primaryArtworkSourceId: "https://img/ep1.jpg",
							},
						},
					]);
					expect(result.relatedEntityGroups).toEqual([
						{
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "media-suggestion",
							entities: [
								{
									externalId: "rec-1",
									name: "Recommended One",
									providerSlug: "podcast.listennotes",
								},
							],
						},
						{
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "podcast-to-genre",
							entities: [
								{ name: "Comedy", externalId: "comedy", providerSlug: "genre.media-catalog" },
							],
						},
					]);
					expect(result.properties).toMatchObject({
						isNsfw: true,
						totalEpisodes: 1,
						publishYear: 2020,
						providerRating: 62,
						publishDate: "2020-01-01",
						description: "A great show.",
						unlinkedCreators: [{ name: "Acme Media", roleCode: "publisher" }],
						sourceUrl: "https://www.listennotes.com/podcasts/My Podcast-pod-1",
					});
					expect(result.assets).toMatchObject([
						{ type: "remote", purpose: "cover", url: "https://img/cover.jpg" },
					]);
					return undefined;
				}),
			),
		);
	});
});
