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

type MyAnimeListAnimeHost = Pick<ScriptHost, "httpCall" | "getPluginConfig" | "getUserSettings">;

const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });

const makeHost = (httpCall: MyAnimeListAnimeHost["httpCall"], allowNsfw = false) =>
	defineSandboxTestHost(provider.manifest, {
		httpCall,
		getUserSettings: () => Effect.succeed({ allowNsfw }),
		getPluginConfig: ({ required: keys = [] }) =>
			Effect.succeed(Object.fromEntries(keys.map((key) => [key, "client-id"]))),
	});

const execution = { metadata: {}, sandboxScriptId: "script_test" };

const emptyPage = () => httpSuccess({ data: [], paging: {} });

describe("anime.myanimelist sandbox script", () => {
	it("loads the MAL client ID and sends it in the auth header", () => {
		const configKeys: string[] = [];
		const host = defineSandboxTestHost(provider.manifest, {
			getUserSettings: () => Effect.succeed({ allowNsfw: false }),
			getPluginConfig: ({ required: keys = [] }) => {
				configKeys.push(...keys);
				return Effect.succeed(Object.fromEntries(keys.map((key) => [key, "client-id"])));
			},
			httpCall: (_method, _url, options) => {
				expect(options?.headers).toEqual({ "X-MAL-CLIENT-ID": "client-id" });
				return httpSuccess({ data: [], paging: {} });
			},
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 1, pageSize: 20, query: "hero" },
				host,
				execution,
			).pipe(
				Effect.map(() => {
					expect(configKeys).toEqual(["malClientId"]);
					return undefined;
				}),
			),
		);
	});

	it("keeps MAL recommendations as related entities", () => {
		const host = makeHost(() =>
			httpSuccess({
				id: 1,
				mean: 8.1,
				genres: [],
				nsfw: "white",
				synopsis: null,
				title: "Source",
				num_episodes: 12,
				main_picture: null,
				start_date: "2024-01-01",
				status: "finished_airing",
				recommendations: [{ node: { id: 2, title: "Anime Pick" } }],
				related_anime: [{ node: { id: 3, title: "Related Anime" } }],
				related_manga: [{ node: { id: 4, title: "Related Manga" } }],
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.relatedEntityGroups).toEqual([
						{
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "media-suggestion",
							entities: [
								{ externalId: "3", name: "Related Anime", providerSlug: "anime.myanimelist" },
								{ externalId: "4", name: "Related Manga", providerSlug: "manga.myanimelist" },
								{ externalId: "2", name: "Anime Pick", providerSlug: "anime.myanimelist" },
							],
						},
						{
							entities: [],
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "anime-to-genre",
						},
					]);
					return undefined;
				}),
			),
		);
	});

	it("maps dates, suggestive content as unrestricted, status casing, and the single airing entry", () => {
		const host = makeHost(() =>
			httpSuccess({
				id: 1,
				mean: 8.1,
				nsfw: "gray",
				title: "Source",
				num_episodes: 12,
				start_date: "2024-01-05",
				status: "currently_airing",
				synopsis: "Plain synopsis",
				main_picture: { large: "https://img/l.jpg", medium: "https://img/m.jpg" },
				genres: [{ name: "Action" }, { name: "sci-fi" }, { name: "Science Fiction" }],
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.properties).toEqual({
						episodes: 12,
						publishYear: 2024,
						providerRating: 81,
						sexualContent: false,
						publishDate: "2024-01-05",
						description: "Plain synopsis",
						productionStatus: "Currently Airing",
						sourceUrl: "https://myanimelist.net/anime/1/Source",
						airingSchedule: [{ episode: 1, airingAt: "2024-01-05T00:00:00.000Z" }],
					});
					expect(result.assets).toMatchObject([
						{ type: "remote", purpose: "cover", url: "https://img/l.jpg" },
						{ type: "remote", purpose: "cover", url: "https://img/m.jpg" },
					]);
					expect(result.relatedEntityGroups?.[1]).toEqual({
						direction: "outgoing",
						synchronization: "authoritative",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "anime-to-genre",
						entities: [
							{ name: "Action", externalId: "action", providerSlug: "genre.media-catalog" },
							{
								name: "Science Fiction",
								externalId: "science fiction",
								providerSlug: "genre.media-catalog",
							},
						],
					});
					return undefined;
				}),
			),
		);
	});
	it("omits absent genres and fails malformed genre collections", () => {
		const omittedHost = makeHost(() => httpSuccess({ id: 1, title: "Source" }));
		const malformedHost = makeHost(() => httpSuccess({ id: 1, title: "Source", genres: "Action" }));
		return Effect.runPromise(
			Effect.gen(function* () {
				const omitted = yield* runSandboxTestScript(
					providerTestOperation("details", provider.operations.details),
					{ externalId: "1" },
					omittedHost,
					execution,
				);
				const malformed = yield* Effect.flip(
					runSandboxTestScript(
						providerTestOperation("details", provider.operations.details),
						{ externalId: "1" },
						malformedHost,
						execution,
					),
				);
				expect(
					omitted.relatedEntityGroups?.some(
						(group) => group.relationshipSchemaSlug === "anime-to-genre",
					),
				).toBe(false);
				expect(mediaFailureMessage(malformed)).toContain("MyAnimeList genres must be an array");
			}),
		);
	});

	it("requests the nsfw flag only when the user allows it outside app-store clients", () => {
		const requestUrls: string[] = [];
		const collectUrl = (url: string) => {
			requestUrls.push(url);
			return emptyPage();
		};
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 1, pageSize: 20, query: "hero" },
				makeHost((_method, url) => collectUrl(url)),
				execution,
			).pipe(
				Effect.flatMap(() =>
					runSandboxTestScript(
						providerTestOperation("search", provider.operations.search),
						{ page: 1, pageSize: 20, query: "hero" },
						makeHost((_method, url) => collectUrl(url), true),
						execution,
					),
				),
				Effect.flatMap(() =>
					runSandboxTestScript(
						providerTestOperation("search", provider.operations.search),
						{ page: 1, pageSize: 20, query: "hero", restricted: true },
						makeHost((_method, url) => collectUrl(url), true),
						execution,
					),
				),
				Effect.map(() => {
					expect(requestUrls[0]).not.toContain("nsfw=true");
					expect(requestUrls[1]).toContain("nsfw=true");
					expect(requestUrls[2]).not.toContain("nsfw=true");
					expect(requestUrls[0]).toContain("https://api.myanimelist.net/v2/anime?");
					return undefined;
				}),
			),
		);
	});

	it("derives paging from the MAL paging cursor", () => {
		const host = makeHost(() =>
			httpSuccess({
				paging: { next: "https://api.myanimelist.net/v2/anime?offset=20" },
				data: [
					{
						node: {
							id: 5,
							title: "Found",
							start_date: "2021-05-10",
							main_picture: { large: "https://img/5.jpg" },
						},
					},
				],
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 1, pageSize: 20, query: "found" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.items).toEqual([
						{ title: "Found", externalId: "5", metadata: [2021], imageUrl: "https://img/5.jpg" },
					]);
					expect(result.details).toEqual({ nextPage: 2 });
					return undefined;
				}),
			),
		);
	});
	it("does not report a fabricated total when paging ends", () => {
		const host = makeHost(() => httpSuccess({ data: [], paging: {} }));
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 3, pageSize: 20, query: "found" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.details).toEqual({ nextPage: null });
					expect(result.details).not.toHaveProperty("totalItems");
				}),
			),
		);
	});

	it("translates to the English or Japanese title MAL lists", () => {
		const urls: string[] = [];
		const host = makeHost((_method, url) => {
			urls.push(url);
			return httpSuccess({
				id: 1,
				title: "Sousou no Frieren",
				alternative_titles: {
					synonyms: [],
					ja: "葬送のフリーレン",
					en: "Frieren: Beyond Journey's End",
				},
			});
		});
		const translate = (language: string) =>
			runSandboxTestScript(
				providerTestOperation("translate", provider.operations.translate),
				{ language, name: "Anime", properties: {}, externalId: "1", entitySchemaSlug: "anime" },
				host,
				execution,
			);
		return Effect.runPromise(
			Effect.all([translate("en-US"), translate("ja"), translate("fr")]).pipe(
				Effect.map((results) => {
					expect(results).toEqual([
						{ name: "Frieren: Beyond Journey's End" },
						{ name: "葬送のフリーレン" },
						{},
					]);
					expect(urls).toEqual([
						"https://api.myanimelist.net/v2/anime/1?fields=alternative_titles",
						"https://api.myanimelist.net/v2/anime/1?fields=alternative_titles",
					]);
					return undefined;
				}),
			),
		);
	});

	it("keeps the main title when MAL has no English title", () => {
		const host = makeHost(() =>
			httpSuccess({
				id: 1,
				title: "Ojamajo Carnival!!",
				alternative_titles: { en: "", synonyms: [], ja: "おジャ魔女カーニバル!!" },
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("translate", provider.operations.translate),
				{
					name: "Anime",
					language: "en",
					properties: {},
					externalId: "1",
					entitySchemaSlug: "anime",
				},
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result).toEqual({});
					return undefined;
				}),
			),
		);
	});
});
