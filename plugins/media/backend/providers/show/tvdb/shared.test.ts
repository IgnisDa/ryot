import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { arrayContaining, stringMatching } from "@ryot-io/testing/matchers";

import provider from "./provider.sandbox";

type TvdbHost = Pick<
	ScriptHost,
	"httpCall" | "getCachedValue" | "setCachedValue" | "getPluginConfig"
>;
const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });
const makeHost = (httpCall: TvdbHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, {
		httpCall,
		log: () => Effect.succeed(null),
		setCachedValue: () => Effect.succeed(null),
		getCachedValue: () => Effect.succeed("Bearer test-token"),
		getPluginConfig: ({ required: keys = [] }) =>
			Effect.succeed(Object.fromEntries(keys.map((key) => [key, "test-api-key"]))),
	});
const execution = { metadata: {}, sandboxScriptId: "script_test" };
describe("show.tvdb sandbox script", () => {
	it("keeps source original language canonical and leaves absent language unset", () =>
		Effect.runPromise(
			Effect.gen(function* () {
				for (const [code, expected] of [
					["fra", "fr"],
					[null, undefined],
					["", undefined],
				] as const) {
					const result = yield* runSandboxTestScript(
						providerTestOperation("details", provider.operations.details),
						{ level: "base", externalId: "1" },
						makeHost((_method, url) =>
							httpSuccess({
								data: url.includes("/translations/")
									? { name: "Translated", originalLanguage: "jpn" }
									: { name: "Source", originalLanguage: code },
							}),
						),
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

	it("fetches and caches a token before searching on a cache miss", () => {
		const cacheWrites: Array<readonly [string, unknown, number]> = [];
		const host = defineSandboxTestHost(provider.manifest, {
			getCachedValue: () => Effect.succeed(null),
			setCachedValue: (key, value, ttl) => {
				cacheWrites.push([key, value, ttl]);
				return Effect.succeed(null);
			},
			getPluginConfig: ({ required: keys = [] }) => {
				expect(keys).toEqual(["tvdbApiKey"]);
				return Effect.succeed({ tvdbApiKey: "test-api-key" });
			},
			httpCall: (_method, url) => {
				const requestUrl = new URL(url);
				expect(requestUrl.host).toBe("api4.thetvdb.com");
				if (requestUrl.pathname === "/v4/login") {
					return httpSuccess({ status: "success", data: { token: "test-token" } });
				}
				expect(requestUrl.pathname).toBe("/v4/search");
				return httpSuccess({ data: [], status: "success", links: { next: null } });
			},
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 1, pageSize: 20, query: "show" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(cacheWrites).toEqual([["tvdb_access_token", "Bearer test-token", 82800]]);
					expect(result.items).toEqual([]);
					return undefined;
				}),
			),
		);
	});
	it("dedupes seasons by number, keeps only official ones sorted by number", () => {
		const requested: string[] = [];
		const host = makeHost((_method, url) => {
			const { pathname, search: query } = new URL(url);
			requested.push(pathname + query);
			if (pathname === "/lookup/shows" && query === "?thetvdb=1") {
				return httpSuccess({ id: 2 });
			}
			if (pathname === "/shows/2/episodes") {
				return httpSuccess([
					{
						id: 80,
						season: 1,
						number: 1,
						airtime: "22:00",
						airdate: "2020-01-01",
						airstamp: "2020-01-02T03:00:00+00:00",
					},
				]);
			}
			if (pathname.endsWith("/series/1/extended")) {
				return httpSuccess({
					data: {
						slug: "my-show",
						name: "My Show",
						image: "show.jpg",
						artworks: [{ image: "show-art.jpg" }],
						status: { id: 2, name: "Ended", recordType: "series" },
						seasons: [
							{ id: 101, number: 1 },
							{ id: 999, number: 1 },
							{ id: 102, number: 2 },
							{ id: 103, number: 3 },
							{ id: 100, number: 0 },
						],
					},
				});
			}
			if (pathname.includes("/translations/")) {
				return httpSuccess({ data: {} });
			}
			if (pathname.endsWith("/seasons/101/extended")) {
				return httpSuccess({
					data: {
						id: 101,
						number: 1,
						year: "2020",
						image: "s1.jpg",
						type: { type: "official" },
						episodes: [
							{
								id: 11,
								number: 1,
								runtime: 42,
								name: "Pilot",
								overview: "ov",
								image: "e1.jpg",
								aired: "2020-01-01",
							},
							{ id: 12, number: 2 },
						],
					},
				});
			}
			if (pathname.endsWith("/seasons/102/extended")) {
				return httpSuccess({
					data: {
						id: 102,
						number: 2,
						type: { type: "official" },
						episodes: [{ id: 21, number: 1, name: "S2E1" }],
					},
				});
			}
			if (pathname.endsWith("/seasons/103/extended")) {
				return httpSuccess({
					data: { id: 103, number: 3, episodes: [], type: { type: "official" } },
				});
			}
			if (pathname.endsWith("/seasons/100/extended")) {
				return httpSuccess({ data: { id: 100, number: 0, type: { type: "alternate" } } });
			}
			return httpSuccess({ data: {} });
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(requested).toEqual<unknown>(
						arrayContaining([
							"/v4/seasons/101/extended",
							"/v4/seasons/102/extended",
							"/v4/seasons/103/extended",
							"/v4/seasons/100/extended",
							"/lookup/shows?thetvdb=1",
							"/shows/2/episodes",
						]),
					);
					expect(requested).not.toContain("/v4/seasons/999/extended");
					expect(result.childEntities).toEqual<unknown>([
						{
							name: "Season 1",
							externalId: "101",
							entitySchemaSlug: "show-season",
							expectedChildEntitySchemaSlug: "show-episode",
							assets: [{ url: "s1.jpg", type: "remote", purpose: "cover", sourceId: "s1.jpg" }],
							properties: { seasonNumber: 1, releaseDate: "2020-01-01", parentShowExternalId: "1" },
							childEntities: [
								{
									name: "Pilot",
									externalId: "11",
									entitySchemaSlug: "show-episode",
									assets: [{ url: "e1.jpg", type: "remote", purpose: "still", sourceId: "e1.jpg" }],
									properties: {
										runtime: 42,
										seasonNumber: 1,
										episodeNumber: 1,
										description: "ov",
										parentShowExternalId: "1",
										publishDate: "2020-01-01",
										primaryArtworkSourceId: "e1.jpg",
										airingAt: "2020-01-02T03:00:00.000Z",
										airingSourceUrl: "https://www.tvmaze.com/episodes/80",
										airingConfirmedAt: stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
									},
								},
								{
									assets: [],
									externalId: "12",
									name: "Episode 2",
									entitySchemaSlug: "show-episode",
									properties: {
										runtime: null,
										seasonNumber: 1,
										episodeNumber: 2,
										description: null,
										publishDate: null,
										parentShowExternalId: "1",
										primaryArtworkSourceId: null,
									},
								},
							],
						},
						{
							assets: [],
							name: "Season 2",
							externalId: "102",
							entitySchemaSlug: "show-season",
							expectedChildEntitySchemaSlug: "show-episode",
							properties: { seasonNumber: 2, releaseDate: null, parentShowExternalId: "1" },
							childEntities: [
								{
									assets: [],
									name: "S2E1",
									externalId: "21",
									entitySchemaSlug: "show-episode",
									properties: {
										runtime: null,
										seasonNumber: 2,
										episodeNumber: 1,
										description: null,
										publishDate: null,
										parentShowExternalId: "1",
										primaryArtworkSourceId: null,
									},
								},
							],
						},
						{
							assets: [],
							name: "Season 3",
							childEntities: [],
							externalId: "103",
							entitySchemaSlug: "show-season",
							expectedChildEntitySchemaSlug: "show-episode",
							properties: { seasonNumber: 3, releaseDate: null, parentShowExternalId: "1" },
						},
					]);
					expect(result.properties).toEqual({
						totalSeasons: 3,
						totalEpisodes: 3,
						publishYear: null,
						description: null,
						productionStatus: "Ended",
						sourceUrl: "https://thetvdb.com/series/my-show",
					});
					expect(result.assets).toMatchObject([
						{ type: "remote", url: "show.jpg", purpose: "cover" },
						{ type: "remote", purpose: "artwork", url: "show-art.jpg" },
					]);
					return undefined;
				}),
			),
		);
	});
	it("applies translation overrides, year fallback, numeric sourceUrl, merged relations", () => {
		const host = makeHost((_method, url) => {
			const { pathname } = new URL(url);
			if (pathname.endsWith("/companies/types")) {
				return httpSuccess({
					data: [
						{ companyTypeId: 1, companyTypeName: "Studio" },
						{ companyTypeId: 2, companyTypeName: "Network" },
					],
				});
			}
			if (pathname.includes("/translations/")) {
				return httpSuccess({ data: { name: "Localized Name", overview: "Localized Desc" } });
			}
			return httpSuccess({
				data: {
					seasons: [],
					year: "not-a-year",
					name: "Canonical Name",
					firstAired: "2015-06-01",
					companies: [
						{ id: 7, name: "Studio X", primaryCompanyType: 1 },
						{ id: 7, name: "Studio X", primaryCompanyType: 2 },
						{ id: 8, name: "Company Y", primaryCompanyType: 99 },
						{ name: "Missing ID", primaryCompanyType: 1 },
					],
					characters: [
						{ peopleId: 5, name: "Hero", personName: "Alice", peopleType: "Actor" },
						{ peopleId: 5, name: "Villain", personName: "Alice", peopleType: "Director" },
						{ peopleId: 5, name: "Hero", personName: "Alice", peopleType: "Actor" },
						{ personName: "Bob", peopleType: "Writer" },
						{ name: " ", peopleId: 6, peopleType: "Actor", personName: "Blank Character" },
						{ peopleId: 7, peopleType: "Actor", personName: "Missing Character" },
					],
				},
			});
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "123" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("Localized Name");
					expect(result.childEntities).toEqual([]);
					expect(result.expectedChildEntitySchemaSlug).toBe("show-season");
					expect(result.properties).toEqual({
						totalSeasons: 0,
						totalEpisodes: 0,
						publishYear: 2015,
						productionStatus: null,
						description: "Localized Desc",
						sourceUrl: "https://thetvdb.com/series/123",
					});
					expect(result.assets).toMatchObject([]);
					expect(result.relatedEntityGroups).toEqual([
						{
							direction: "incoming",
							synchronization: "authoritative",
							relationshipSchemaSlug: "person-to-show",
							coverage: {
								status: "source-limited",
								reason: "TVDB show characters inventory was missing or malformed",
							},
							entities: [
								{
									name: "Alice",
									externalId: "5",
									providerSlug: "person.tvdb",
									relationshipProperties: {
										isUncredited: false,
										character: "Hero / Villain",
										roles: ["Actor", "Director"],
										creditKinds: ["cast", "crew"],
									},
								},
								{
									externalId: "6",
									name: "Blank Character",
									providerSlug: "person.tvdb",
									relationshipProperties: { roles: ["Actor"], creditKinds: ["cast"] },
								},
								{
									externalId: "7",
									name: "Missing Character",
									providerSlug: "person.tvdb",
									relationshipProperties: { roles: ["Actor"], creditKinds: ["cast"] },
								},
							],
						},
						{
							direction: "incoming",
							synchronization: "authoritative",
							relationshipSchemaSlug: "company-to-show",
							coverage: {
								status: "source-limited",
								reason: "TVDB show companies inventory was missing or malformed",
							},
							entities: [
								{
									externalId: "7",
									name: "Studio X",
									providerSlug: "company.tvdb",
									relationshipProperties: { roles: ["Studio", "Network"] },
								},
								{
									externalId: "8",
									name: "Company Y",
									providerSlug: "company.tvdb",
									relationshipProperties: { roles: [] },
								},
							],
						},
						{
							entities: [],
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "media-suggestion",
						},
					]);
					return undefined;
				}),
			),
		);
	});

	it.each([
		{
			inventories: {},
			label: "missing inventories",
			peopleCoverage: {
				status: "source-limited",
				reason: "TVDB show characters inventory was missing or malformed",
			},
			companyCoverage: {
				status: "source-limited",
				reason: "TVDB show companies inventory was missing or malformed",
			},
		},
		{
			label: "explicit empty inventories",
			peopleCoverage: { status: "complete" },
			companyCoverage: { status: "complete" },
			inventories: { companies: {}, characters: [] },
		},
	])(
		"reports full show credit coverage for $label",
		({ inventories, peopleCoverage, companyCoverage }) => {
			const host = makeHost((_method, url) => {
				const { pathname } = new URL(url);
				if (pathname.endsWith("/companies/types")) {
					return httpSuccess({ data: [] });
				}
				if (pathname.includes("/translations/")) {
					return httpSuccess({ data: {} });
				}
				return httpSuccess({ data: { seasons: [], name: "Show", ...inventories } });
			});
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
								({ relationshipSchemaSlug }) => relationshipSchemaSlug === "person-to-show",
							),
						).toMatchObject({
							entities: [],
							direction: "incoming",
							coverage: peopleCoverage,
							synchronization: "authoritative",
						});
						expect(
							groups.find(
								({ relationshipSchemaSlug }) => relationshipSchemaSlug === "company-to-show",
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

	it("derives season and episode translation paths from the parent show id", () => {
		const requested: Array<{ path: string; method: string }> = [];
		const host = makeHost((method, url) => {
			const { pathname } = new URL(url);
			requested.push({ method, path: pathname });
			if (pathname.includes("/translations/")) {
				return httpSuccess({ data: { name: "Localized", overview: "Localized Desc" } });
			}
			return httpSuccess({
				data: {
					artworks: [
						{ language: "eng", image: "art.jpg" },
						{ image: "x", language: "fra" },
					],
				},
			});
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("translate", provider.operations.translate),
				{
					language: "en",
					name: "Season",
					externalId: "555",
					entitySchemaSlug: "show-season",
					properties: { parentShowExternalId: "10" },
				},
				host,
				execution,
			).pipe(
				Effect.flatMap((seasonResult) => {
					expect(requested).toContainEqual({ method: "GET", path: "/v4/seasons/555/extended" });
					expect(requested).toContainEqual({
						method: "GET",
						path: "/v4/seasons/555/translations/eng",
					});
					expect(seasonResult).toEqual({
						name: "Localized",
						properties: {
							description: "Localized Desc",
							localizedArtwork: { type: "remote", url: "art.jpg", purpose: "cover" },
						},
					});
					return runSandboxTestScript(
						providerTestOperation("translate", provider.operations.translate),
						{
							language: "en",
							name: "Episode",
							externalId: "777",
							entitySchemaSlug: "show-episode",
							properties: { parentShowExternalId: "10" },
						},
						host,
						execution,
					);
				}),
				Effect.map((episodeResult) => {
					expect(requested).toContainEqual({ method: "GET", path: "/v4/episodes/777/extended" });
					expect(requested).toContainEqual({
						method: "GET",
						path: "/v4/episodes/777/translations/eng",
					});
					expect(episodeResult).toEqual({
						name: "Localized",
						properties: {
							description: "Localized Desc",
							localizedArtwork: { type: "remote", url: "art.jpg", purpose: "still" },
						},
					});
					return undefined;
				}),
			),
		);
	});
	it("rejects an unsupported translation entity schema", () => {
		const host = makeHost(() => httpSuccess({ data: {} }));
		return expect(
			Effect.runPromise(
				runSandboxTestScript(
					providerTestOperation("translate", provider.operations.translate),
					{
						language: "en",
						externalId: "1",
						name: "Canonical record",
						entitySchemaSlug: "person",
						properties: { parentShowExternalId: "10" },
					},
					host,
					execution,
				),
			),
		).rejects.toThrow("show.tvdb translate supports only show, show-season, and show-episode");
	});
	it("maps search results with name-to-title fallback and pagination", () => {
		const host = makeHost(() =>
			httpSuccess({
				links: { next: "https://api4.thetvdb.com/v4/search?offset=20" },
				data: [
					{ tvdb_id: "42", poster: "p.jpg", name: "Found Show" },
					{ tvdb_id: "43", title: "Title Only" },
				],
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 1, pageSize: 20, query: "test" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.items).toEqual([
						{ externalId: "42", imageUrl: "p.jpg", title: "Found Show" },
						{ externalId: "43", title: "Title Only" },
					]);
					expect(result.details).toEqual({ nextPage: 2, totalItems: 2 });
					return undefined;
				}),
			),
		);
	});
});
