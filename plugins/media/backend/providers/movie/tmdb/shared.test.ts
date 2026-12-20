import { describe, expect, it } from "bun:test";

import { type ScriptHost, upsertedGlobalEntity } from "@ryot-io/plugin-backend-sdk/core";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";

import provider from "./provider.sandbox";
import trending from "./trending.sandbox";

const trendingManifest = trending.manifest;

type TmdbHost = Pick<ScriptHost, "httpCall" | "getPluginConfig" | "getUserSettings">;
const httpSuccess = (body: unknown) =>
	Effect.succeed({
		status: 200,
		headers: {},
		body: typeof body === "string" ? body : JSON.stringify(body),
	});
const makeHost = (httpCall: TmdbHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, {
		httpCall,
		getUserSettings: () => Effect.succeed({ allowNsfw: false }),
		getPluginConfig: ({ required: keys = [] }) =>
			Effect.succeed(Object.fromEntries(keys.map((key) => [key, "token"]))),
	});
type MovieFixtures = {
	images?: unknown;
	movie: Record<string, unknown>;
	appended?: Record<string, unknown>;
};
const makeMovieHost = (fixtures: MovieFixtures, requests: URL[] = []) =>
	makeHost((_method, url) => {
		const requestUrl = new URL(url);
		requests.push(requestUrl);
		if (requestUrl.pathname === "/3/movie/1") {
			const keys = (requestUrl.searchParams.get("append_to_response") ?? "").split(",");
			return httpSuccess({
				...fixtures.movie,
				...Object.fromEntries(
					keys.flatMap((key) =>
						fixtures.appended && key in fixtures.appended ? [[key, fixtures.appended[key]]] : [],
					),
				),
			});
		}
		return httpSuccess(fixtures.images ?? { posters: [], backdrops: [] });
	});
const execution = { metadata: {}, sandboxScriptId: "script_test" };
const image = (purpose: "cover" | "backdrop", path: string) => ({
	purpose,
	type: "remote",
	url: `https://image.tmdb.org/t/p/${purpose === "cover" ? "w500" : "w780"}${path}`,
});

describe("movie.tmdb sandbox script", () => {
	it("keeps source original language canonical and leaves absent language unset", () =>
		Effect.runPromise(
			Effect.gen(function* () {
				for (const [code, expected] of [
					["fra", "fr"],
					["cn", "yue"],
					["xx", "zxx"],
					[null, undefined],
					["", undefined],
				] as const) {
					const result = yield* runSandboxTestScript(
						providerTestOperation("details", provider.operations.details),
						{ level: "base", externalId: "1" },
						makeMovieHost({ movie: { id: 1, title: "Source", original_language: code } }),
						execution,
					);
					if (expected === undefined) {
						expect(result.properties).not.toHaveProperty("originalLanguage");
					} else {
						expect(result.properties).toMatchObject({ originalLanguage: expected });
					}
				}
			}),
		));

	it("declares trending as a provider-associated operation", () => {
		expect({
			kind: trendingManifest.kind,
			slug: trendingManifest.slug,
			operation: "operation" in trending ? trending.operation : null,
		}).toEqual({ operation: null, kind: "operation", slug: "movie.tmdb.trending" });
	});

	it("keeps TMDB recommendations as related entities", () => {
		const host = makeMovieHost({
			appended: {
				credits: { cast: [], crew: [] },
				"watch/providers": { results: {} },
				recommendations: {
					results: [
						{ id: 2, name: "Pick One", title: "Pick One" },
						{ id: 3, name: "Pick Two", title: "Pick Two" },
					],
				},
			},
			movie: {
				id: 1,
				genres: [],
				adult: false,
				runtime: 120,
				overview: null,
				title: "Source",
				vote_average: 7.5,
				status: "Released",
				production_companies: [],
				poster_path: "/poster.jpg",
				release_date: "2024-01-01",
				belongs_to_collection: null,
				backdrop_path: "/backdrop.jpg",
			},
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.assets).toMatchObject([
						image("cover", "/poster.jpg"),
						image("backdrop", "/backdrop.jpg"),
					]);
					expect(result.relatedEntityGroups).toEqual([
						{
							entities: [],
							direction: "incoming",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "person-to-movie",
						},
						{
							entities: [],
							direction: "incoming",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "company-to-movie",
						},
						{
							entities: [],
							direction: "incoming",
							synchronization: "additive",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "movie-group-to-movie",
						},
						{
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "media-suggestion",
							entities: [
								{ externalId: "2", name: "Pick One", providerSlug: "movie.tmdb" },
								{ externalId: "3", name: "Pick Two", providerSlug: "movie.tmdb" },
							],
						},
						{
							entities: [],
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "movie-to-genre",
						},
					]);
					return undefined;
				}),
			),
		);
	});

	it("keeps the full cast and explicit first-billed order from full credits", () => {
		const cast = Array.from({ length: 25 }, (_, index) => ({
			known_for_department: "Acting",
			id: index === 24 ? 2227 : index + 1,
			order: index === 24 ? 0 : index + 1,
			character: `Character ${index + 1}`,
			name: index === 24 ? "Nicole Kidman" : `Cast member ${index + 1}`,
		}));
		const host = makeMovieHost({
			movie: { id: 1, title: "Source", production_companies: [] },
			appended: { credits: { cast, crew: [] }, "watch/providers": { results: {} } },
		});

		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					const people = result.relatedEntityGroups?.find(
						({ relationshipSchemaSlug }) => relationshipSchemaSlug === "person-to-movie",
					)?.entities;
					expect(people).toHaveLength(25);
					expect(people?.find(({ externalId }) => externalId === "2227")).toMatchObject({
						name: "Nicole Kidman",
						relationshipProperties: { order: 0, isGuest: false, creditKinds: ["cast"] },
					});
					return undefined;
				}),
			),
		);
	});

	it.each([
		{
			appended: {},
			label: "missing inventories",
			movie: { id: 1, title: "Source" },
			peopleCoverage: {
				status: "source-limited",
				reason: "TMDB movie credits did not include cast and crew arrays",
			},
			companyCoverage: {
				status: "source-limited",
				reason: "TMDB movie production companies inventory was missing or malformed",
			},
		},
		{
			label: "malformed inventories",
			appended: { credits: { crew: [], cast: [{}] } },
			movie: { id: 1, title: "Source", production_companies: [{}] },
			peopleCoverage: {
				status: "source-limited",
				reason: "TMDB movie credits did not include cast and crew arrays",
			},
			companyCoverage: {
				status: "source-limited",
				reason: "TMDB movie production companies inventory was missing or malformed",
			},
		},
		{
			label: "explicit empty inventories",
			peopleCoverage: { status: "complete" },
			companyCoverage: { status: "complete" },
			appended: { credits: { cast: [], crew: [] } },
			movie: { id: 1, title: "Source", production_companies: [] },
		},
	])(
		"reports full movie credit coverage for $label",
		({ movie, appended, peopleCoverage, companyCoverage }) => {
			const host = makeMovieHost({ movie, appended });
			return Effect.runPromise(
				runSandboxTestScript(
					providerTestOperation("details", provider.operations.details),
					{ externalId: "1" },
					host,
					execution,
				).pipe(
					Effect.map((result) => {
						const groups = result.relatedEntityGroups ?? [];
						expect(
							groups.find(
								({ relationshipSchemaSlug }) => relationshipSchemaSlug === "person-to-movie",
							),
						).toMatchObject({
							entities: [],
							direction: "incoming",
							coverage: peopleCoverage,
							synchronization: "authoritative",
						});
						expect(
							groups.find(
								({ relationshipSchemaSlug }) => relationshipSchemaSlug === "company-to-movie",
							),
						).toMatchObject({
							entities: [],
							direction: "incoming",
							coverage: companyCoverage,
							synchronization: "authoritative",
						});
						return undefined;
					}),
				),
			);
		},
	);

	it("appends only watch providers to the movie request at base level and omits credit and recommendation groups", () => {
		const requests: URL[] = [];
		const host = makeMovieHost(
			{
				movie: { id: 1, title: "Source" },
				appended: {
					credits: { crew: [], cast: [{ id: 5, name: "Actor" }] },
					recommendations: { results: [{ id: 2, title: "Pick" }] },
				},
			},
			requests,
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ level: "base", externalId: "1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(
						requests.map(({ pathname, searchParams }) => [
							pathname,
							searchParams.get("append_to_response"),
							searchParams.get("language"),
						]),
					).toEqual([["/3/movie/1", "watch/providers", "en"]]);
					expect(
						result.relatedEntityGroups?.map(({ relationshipSchemaSlug }) => relationshipSchemaSlug),
					).toEqual(["movie-group-to-movie"]);
					return undefined;
				}),
			),
		);
	});

	it("appends credits and recommendations to the movie request at full level and by default", () => {
		const requests: URL[] = [];
		const host = makeMovieHost({ movie: { id: 1, title: "Source" } }, requests);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "1" },
				host,
				execution,
			).pipe(
				Effect.flatMap(() =>
					runSandboxTestScript(
						providerTestOperation("details", provider.operations.details),
						{ level: "full", externalId: "1" },
						host,
						execution,
					),
				),
				Effect.map(() => {
					expect(
						requests.map(({ searchParams }) => searchParams.get("append_to_response")),
					).toEqual([
						"watch/providers,credits,recommendations",
						"watch/providers,credits,recommendations",
					]);
					return undefined;
				}),
			),
		);
	});

	it("fetches the complete artwork inventory across languages and purposes", () => {
		const requests: URL[] = [];
		const posters = Array.from({ length: 200 }, (_, index) => ({
			file_path: `/poster-${index}.jpg`,
			iso_639_1: index % 2 === 0 ? "fr" : "de",
		}));
		const host = makeMovieHost(
			{
				movie: { id: 1, title: "Source" },
				images: {
					posters,
					logos: [{ iso_639_1: "ja", file_path: "/logo.svg" }],
					backdrops: [{ iso_639_1: null, file_path: "/backdrop.jpg" }],
				},
			},
			requests,
		);
		return Effect.runPromise(
			Effect.gen(function* () {
				const result = yield* runSandboxTestScript(
					providerTestOperation("assets", provider.operations.assets),
					{ properties: {}, externalId: "1", continuation: null, entitySchemaSlug: "movie" },
					host,
					execution,
				);
				expect(result.coverage).toEqual({ status: "complete" });
				expect(requests.map(({ pathname, search: query }) => [pathname, query])).toEqual([
					["/3/movie/1/images", ""],
				]);
				expect(result.assets.map(({ sourceId }) => sourceId)).toEqual([
					...posters.map(({ file_path }) => file_path),
					"/backdrop.jpg",
					"/logo.svg",
				]);
				expect(result.assets[0]).toMatchObject({ language: "fr", purpose: "cover" });
				expect(result.assets[1]).toMatchObject({ language: "de", purpose: "cover" });
				expect(result.assets.at(-1)).toMatchObject({ language: "ja", purpose: "logo" });
			}),
		);
	});

	it("groups TMDB watch providers under each country that carries the movie", () => {
		const host = makeMovieHost({
			movie: { id: 1, title: "Source" },
			appended: {
				"watch/providers": {
					results: {
						AU: { flatrate: [{ logo_path: "/nameless.jpg" }] },
						GB: { buy: [{ logo_path: "/apple.jpg", provider_name: "Apple TV" }] },
						IN: { flatrate: [{ provider_name: "Netflix", logo_path: "/netflix.jpg" }] },
						US: {
							rent: [{ provider_name: "Netflix" }],
							link: "https://www.themoviedb.org/movie/1/watch?locale=US",
						},
					},
				},
			},
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.properties).toMatchObject({
						watchProviders: [
							{
								link: null,
								country: "GB",
								providers: [
									{
										offers: ["buy"],
										name: "Apple TV",
										image: "https://image.tmdb.org/t/p/w342/apple.jpg",
									},
								],
							},
							{
								link: null,
								country: "IN",
								providers: [
									{
										name: "Netflix",
										offers: ["stream"],
										image: "https://image.tmdb.org/t/p/w342/netflix.jpg",
									},
								],
							},
							{
								country: "US",
								link: "https://www.themoviedb.org/movie/1/watch?locale=US",
								providers: [{ image: null, name: "Netflix", offers: ["rent"] }],
							},
						],
					});
					return undefined;
				}),
			),
		);
	});

	it.each([
		["pt-BR", "Filme brasileiro"],
		["pt-PT", "Filme português"],
		["zh-Hans", "简体标题"],
		["zh-Hant", "繁體標題"],
	])("selects the requested region and script for %s", (language, title) => {
		const host = makeHost((_method, url) =>
			httpSuccess(
				url.includes("/translations")
					? {
							translations: [
								{ iso_639_1: "pt", iso_3166_1: "PT", data: { title: "Filme português" } },
								{ iso_639_1: "pt", iso_3166_1: "BR", data: { title: "Filme brasileiro" } },
								{ iso_639_1: "zh", iso_3166_1: "TW", data: { title: "繁體標題" } },
								{ iso_639_1: "zh", iso_3166_1: "CN", data: { title: "简体标题" } },
							],
						}
					: { posters: [] },
			),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("translate", provider.operations.translate),
				{ language, name: "Movie", properties: {}, externalId: "1", entitySchemaSlug: "movie" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.name).toBe(title);
				}),
			),
		);
	});

	it("does not substitute a Traditional Chinese title for Simplified Chinese", () => {
		const host = makeHost((_method, url) =>
			httpSuccess(
				url.includes("/translations")
					? { translations: [{ iso_639_1: "zh", iso_3166_1: "TW", data: { title: "繁體標題" } }] }
					: { posters: [] },
			),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("translate", provider.operations.translate),
				{
					name: "Movie",
					properties: {},
					externalId: "1",
					language: "zh-Hans",
					entitySchemaSlug: "movie",
				},
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result).toEqual({});
				}),
			),
		);
	});

	it.each([
		["fr-FR", "fr", "fr", "FR", "Film"],
		["fre-FR", "fr", "fr", "FR", "Film"],
		["ar-EG", "ar", "ar", "EG", "فيلم"],
		["yue-Hans-CN", "cn", "yue", "CN", "电影"],
	])("selects a localized cover for %s", (language, providerCode, canonicalCode, region, title) => {
		const requests: URL[] = [];
		const host = makeHost((_method, url) => {
			const request = new URL(url);
			requests.push(request);
			return request.pathname.endsWith("/translations")
				? httpSuccess({
						translations: [{ data: { title }, iso_3166_1: region, iso_639_1: providerCode }],
					})
				: httpSuccess({
						posters: [
							{ iso_639_1: "en", file_path: "/poster-en.jpg" },
							{ iso_639_1: providerCode, file_path: "/localized-poster.jpg" },
						],
					});
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("translate", provider.operations.translate),
				{ language, name: "Movie", properties: {}, externalId: "1", entitySchemaSlug: "movie" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(
						requests
							.find((request) => request.pathname.endsWith("/images"))
							?.searchParams.get("include_image_language"),
					).toBe(providerCode);
					expect(result.name).toBe(title);
					expect(result.properties).toMatchObject({
						localizedArtwork: {
							type: "remote",
							purpose: "cover",
							language: canonicalCode,
							url: "https://image.tmdb.org/t/p/w500/localized-poster.jpg",
						},
					});
				}),
			),
		);
	});

	it("returns the TMDB trending movies it fetched, deduplicated in fetch order", () => {
		const requestedPages: string[] = [];
		const host = defineSandboxTestHost(provider.manifest, {
			getPluginConfig: ({ required: keys = [] }) =>
				Effect.succeed(Object.fromEntries(keys.map((key) => [key, "token"]))),
			httpCall: (_method, url) => {
				const requestUrl = new URL(url);
				expect(requestUrl.pathname).toBe("/3/trending/movie/day");
				requestedPages.push(requestUrl.searchParams.get("page") ?? "");
				if (requestUrl.searchParams.get("page") === "1") {
					return httpSuccess({
						results: [
							{ id: 1, title: "First Movie" },
							{ id: 2, original_title: "Second Movie" },
							{ id: 3, title: "" },
						],
					});
				}
				return requestUrl.searchParams.get("page") === "2"
					? httpSuccess({ results: [{ id: 4, title: "Third Movie" }] })
					: httpSuccess({ results: [{ id: 5, title: "Fourth Movie" }] });
			},
		});
		return Effect.runPromise(
			runSandboxTestScript(trending, {}, host, execution).pipe(
				Effect.map((result) => {
					expect(requestedPages).toEqual(["1", "2", "3"]);
					expect(result.changes?.globalEntities).toEqual([
						{
							properties: {},
							externalId: "1",
							populatedAt: null,
							name: "First Movie",
							entitySchemaSlug: "movie",
						},
						{
							properties: {},
							externalId: "2",
							populatedAt: null,
							name: "Second Movie",
							entitySchemaSlug: "movie",
						},
						{
							properties: {},
							externalId: "4",
							populatedAt: null,
							name: "Third Movie",
							entitySchemaSlug: "movie",
						},
						{
							properties: {},
							externalId: "5",
							populatedAt: null,
							name: "Fourth Movie",
							entitySchemaSlug: "movie",
						},
					]);
					expect(result.output).toEqual({ itemCount: 4, status: "fetched" });
					expect(
						result.changes?.globalRelationships?.[0]?.relationships.map(({ source }) => source),
					).toEqual(
						result.changes?.globalEntities?.map(({ externalId }) =>
							upsertedGlobalEntity("movie", externalId),
						),
					);
					return undefined;
				}),
			),
		);
	});

	it("logs and reports a failed status when the TMDB trending fetch fails", () => {
		const logs: Parameters<ScriptHost["log"]>[0][] = [];
		const host = defineSandboxTestHost(provider.manifest, {
			httpCall: () => Effect.fail({ message: "provider unavailable" }),
			log: (entries) =>
				Effect.sync(() => {
					logs.push(entries);
					return null;
				}),
			getPluginConfig: ({ required: keys = [] }) =>
				Effect.succeed(Object.fromEntries(keys.map((key) => [key, "token"]))),
		});
		return Effect.runPromise(
			runSandboxTestScript(trending, {}, host, execution).pipe(
				Effect.map((result) => {
					expect(result).toEqual({ output: { status: "failed" } });
					expect(logs).toEqual([
						[
							{
								level: "warning",
								message: "trending provider skipped",
								attributes: { providerSlug: "movie.tmdb", error: "provider unavailable" },
							},
						],
					]);
					return undefined;
				}),
			),
		);
	});
});
