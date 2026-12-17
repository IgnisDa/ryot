import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { GraphqlResponseError } from "@ryot-io/plugin-backend-sdk/graphql";
import {
	defineSandboxTestHost,
	graphqlTestRequest,
	graphqlTestResponse,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { anilistQueries } from "../../../lib/vendors/anilist";
import { anilistTitle, animeDetailsMedia } from "../../../lib/vendors/anilist.test-support";
import provider from "./provider.sandbox";

type AnilistAnimeHost = Pick<ScriptHost, "httpCall" | "getUserSettings">;
const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });
const makeHost = (httpCall: AnilistAnimeHost["httpCall"], allowNsfw = false) =>
	defineSandboxTestHost(provider.manifest, {
		httpCall,
		getUserSettings: () => Effect.succeed({ allowNsfw }),
	});
const execution = { metadata: {}, sandboxScriptId: "script_test" };
const searchResponse = () =>
	graphqlTestResponse(anilistQueries.mediaSearch, { Page: { media: [], pageInfo: { total: 41 } } });

describe("anime.anilist sandbox script", () => {
	it("fetches all three airing schedule pages and keeps the unpaged studios inventory", () => {
		const bodies: string[] = [];
		const host = makeHost((_method, _url, options) => {
			bodies.push(options?.body ?? "");
			const page = bodies.length;
			const airingSchedule = {
				pageInfo: { hasNextPage: page < 3 },
				nodes: [
					{ episode: page, airingAt: 1700000000 + page * 60 },
					{ episode: page, airingAt: 1700000000 + page * 60 },
				],
			};
			return page === 1
				? graphqlTestResponse(anilistQueries.animeDetails, {
						Media: animeDetailsMedia({
							airingSchedule,
							studios: { nodes: [{ id: 5, name: "Studio" }] },
						}),
					})
				: graphqlTestResponse(anilistQueries.airingSchedule, { Media: { airingSchedule } });
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(bodies).toHaveLength(3);
					expect(bodies[0]).toContain("recommendations(page: 1, perPage: 25, sort: RATING_DESC)");
					expect(graphqlTestRequest({ body: bodies[1] })?.variables).toEqual({ id: 1, page: 2 });
					expect(graphqlTestRequest({ body: bodies[2] })?.variables).toEqual({ id: 1, page: 3 });
					expect(result.properties).toMatchObject({
						airingSchedule: [
							{ episode: 1, airingAt: "2023-11-14T22:14:20.000Z" },
							{ episode: 2, airingAt: "2023-11-14T22:15:20.000Z" },
							{ episode: 3, airingAt: "2023-11-14T22:16:20.000Z" },
						],
					});
					expect(result.relatedEntityGroups?.[0]).toMatchObject({
						synchronization: "authoritative",
						coverage: { status: "complete" },
					});
				}),
			),
		);
	});
	it("keeps recommendations as related entities", () => {
		const host = makeHost(() =>
			graphqlTestResponse(anilistQueries.animeDetails, {
				Media: animeDetailsMedia({
					recommendations: {
						nodes: [
							{ mediaRecommendation: { id: 2, type: "ANIME", title: anilistTitle("Anime Pick") } },
							{ mediaRecommendation: { id: 3, type: "MANGA", title: anilistTitle("Manga Pick") } },
							{ mediaRecommendation: null },
						],
					},
				}),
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
							entities: [],
							direction: "incoming",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "company-to-anime",
						},
						{
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "media-suggestion",
							entities: [
								{ externalId: "2", name: "Anime Pick", providerSlug: "anime.anilist" },
								{ externalId: "3", name: "Manga Pick", providerSlug: "manga.anilist" },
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

	it("rejects a response whose studio lacks an id", () => {
		const host = makeHost(() =>
			httpSuccess({
				data: { Media: { ...animeDetailsMedia(), studios: { nodes: [{ name: "Studio" }] } } },
			}),
		);

		return Effect.runPromise(
			Effect.flip(
				runSandboxTestScript(
					providerTestOperation("details", provider.operations.details),
					{ externalId: "1" },
					host,
					execution,
				),
			).pipe(
				Effect.map((error) => {
					expect(error).toBeInstanceOf(GraphqlResponseError);
					expect(error.message).toStartWith("AniList returned an unexpected AnilistAnimeDetails");
				}),
			),
		);
	});

	it("preserves description formatting, title-cases status, and orders the airing schedule", () => {
		const host = makeHost(() =>
			graphqlTestResponse(anilistQueries.animeDetails, {
				Media: animeDetailsMedia({
					episodes: 24,
					isAdult: true,
					averageScore: 84,
					recommendations: null,
					status: "NOT_YET_RELEASED",
					bannerImage: "https://img/banner.jpg",
					startDate: { day: null, year: 2020, month: null },
					coverImage: { extraLarge: "https://img/cover.jpg" },
					nextAiringEpisode: { episode: 3, airingAt: 1700001200 },
					genres: ["Action", "Action", "sci-fi", "Science Fiction", null],
					description: 'Line one<br>Line <span class="markdown_spoiler"><i>two</i></span>',
					studios: {
						nodes: [
							{ id: 5, name: "Studio A" },
							{ id: 5, name: "Duplicate" },
						],
					},
					airingSchedule: {
						pageInfo: { hasNextPage: false },
						nodes: [
							{ episode: 2, airingAt: 1700000600 },
							{ episode: 1, airingAt: 1700000000 },
						],
					},
				}),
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
					expect(result.relatedEntityGroups?.[0]?.entities).toEqual([
						{
							externalId: "5",
							name: "Studio A",
							providerSlug: "company.anilist",
							relationshipProperties: { roles: [], roleCodes: ["studio"] },
						},
					]);
					expect(result.properties).toEqual({
						episodes: 24,
						publishYear: 2020,
						providerRating: 84,
						sexualContent: true,
						productionStatus: "Not Yet Released",
						sourceUrl: "https://anilist.co/anime/1/Source",
						description: "Line one\\\nLine :spoiler[*two*]",

						airingSchedule: [
							{ episode: 1, airingAt: "2023-11-14T22:13:20.000Z" },
							{ episode: 2, airingAt: "2023-11-14T22:23:20.000Z" },
							{ episode: 3, airingAt: "2023-11-14T22:33:20.000Z" },
						],
					});
					expect(result.assets).toMatchObject([
						{ type: "remote", purpose: "cover", url: "https://img/cover.jpg" },
						{ type: "remote", purpose: "backdrop", url: "https://img/banner.jpg" },
					]);
					expect(result.relatedEntityGroups?.[2]).toEqual({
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
	it("requests non-adult media only until the user allows NSFW", () => {
		const requestBodies: string[] = [];
		const collectBody = (options: undefined | { body?: string | undefined }) => {
			requestBodies.push(options?.body ?? "");
			return searchResponse();
		};
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 2, pageSize: 20, query: "hero" },
				makeHost((_method, url, options) => {
					expect(new URL(url).host).toBe("graphql.anilist.co");
					return collectBody(options);
				}),
				execution,
			).pipe(
				Effect.flatMap((result) => {
					expect(result.details).toEqual({ nextPage: 3, totalItems: 41 });
					return runSandboxTestScript(
						providerTestOperation("search", provider.operations.search),
						{ page: 3, pageSize: 20, query: "hero" },
						makeHost((_method, url, options) => {
							expect(new URL(url).host).toBe("graphql.anilist.co");
							return collectBody(options);
						}, true),
						execution,
					);
				}),
				Effect.map((result) => {
					expect(result.details).toEqual({ totalItems: 41, nextPage: null });
					const [defaultBody, nsfwBody] = requestBodies.map((body): unknown => JSON.parse(body));
					expect(defaultBody).toMatchObject({
						variables: { page: 2, perPage: 20, type: "ANIME", search: "hero", isAdult: false },
					});
					expect(nsfwBody).toHaveProperty("variables", {
						page: 3,
						perPage: 20,
						type: "ANIME",
						search: "hero",
					});
					return undefined;
				}),
			),
		);
	});
	it("maps search items and drops entries without a usable title", () => {
		const host = makeHost(() =>
			graphqlTestResponse(anilistQueries.mediaSearch, {
				Page: {
					pageInfo: { total: 3 },
					media: [
						{
							id: 7,
							bannerImage: null,
							coverImage: { extraLarge: "https://img/7.jpg" },
							startDate: { day: null, year: 2001, month: null },
							title: anilistTitle(null, { romaji: "Romaji Pick" }),
						},
						{
							id: 9,
							startDate: null,
							coverImage: null,
							bannerImage: null,
							title: anilistTitle(" "),
						},
						null,
					],
				},
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 1, pageSize: 20, query: "pick" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.items).toEqual([
						{
							externalId: "7",
							metadata: [2001],
							title: "Romaji Pick",
							imageUrl: "https://img/7.jpg",
						},
					]);
					return undefined;
				}),
			),
		);
	});
	it("translates only supported languages using the requested title", () => {
		const host = makeHost(() =>
			graphqlTestResponse(anilistQueries.mediaTranslation, {
				Media: {
					id: 1,
					type: "ANIME",
					title: anilistTitle("English", { romaji: "Romaji", native: "Native" }),
				},
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("translate", provider.operations.translate),
				{
					name: "Anime",
					properties: {},
					externalId: "1",
					language: "ja-latn",
					entitySchemaSlug: "anime",
				},
				host,
				execution,
			).pipe(
				Effect.flatMap((result) => {
					expect(result).toEqual({ name: "Romaji" });
					return runSandboxTestScript(
						providerTestOperation("translate", provider.operations.translate),
						{
							name: "Anime",
							language: "fr",
							properties: {},
							externalId: "1",
							entitySchemaSlug: "anime",
						},
						host,
						execution,
					);
				}),
				Effect.map((result) => {
					expect(result).toEqual({});
					return undefined;
				}),
			),
		);
	});
	it("rejects non-numeric external ids", () => {
		const host = makeHost(() => httpSuccess({ data: {} }));
		return expect(
			Effect.runPromise(
				runSandboxTestScript(
					providerTestOperation("details", provider.operations.details),
					{ externalId: "abc" },
					host,
					execution,
				),
			),
		).rejects.toThrow("externalId must be a numeric AniList media ID");
	});
});
