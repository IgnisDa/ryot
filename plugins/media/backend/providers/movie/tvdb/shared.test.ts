import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";

import provider from "./provider.sandbox";

type TvdbHost = Pick<
	ScriptHost,
	"httpCall" | "getCachedValue" | "setCachedValue" | "getPluginConfig"
>;
const httpSuccess = (body: unknown) =>
	Effect.succeed({
		status: 200,
		headers: {},
		body: typeof body === "string" ? body : JSON.stringify(body),
	});
const makeHost = (httpCall: TvdbHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, {
		httpCall,
		setCachedValue: () => Effect.succeed(null),
		getCachedValue: () => Effect.succeed("Bearer test-token"),
		getPluginConfig: ({ required: keys = [] }) =>
			Effect.succeed(Object.fromEntries(keys.map((key) => [key, "test-api-key"]))),
	});
const execution = { metadata: {}, sandboxScriptId: "script_test" };
describe("movie.tvdb sandbox script", () => {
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

	it("maps only official lists, merges duplicate person roles, and preserves group order", () => {
		const host = makeHost((_method, url) =>
			url.includes("/translations/")
				? httpSuccess({})
				: httpSuccess({
						data: {
							name: "Movie",
							companies: { studio: [{ id: 5, name: "Studio X" }] },
							lists: [
								{ id: 10, is_official: true, name: "Official List" },
								{ id: "20", isOfficial: true, name: "String Id List" },
								{ id: 30, name: "Unofficial", is_official: false },
								{ name: "No Id", is_official: true },
							],
							characters: [
								{ peopleId: 1, name: "Hero", peopleType: "Actor", personName: "Actor A" },
								{ peopleId: 1, name: "Villain", personName: "Actor A", peopleType: "Director" },
								{ peopleId: 1, name: "Hero", peopleType: "Actor", personName: "Actor A" },
								{ name: "  ", peopleId: 2, peopleType: "Writer", personName: "Actor B" },
								{ peopleId: 3, personName: "Actor C" },
								{ peopleType: "Writer", personName: "Unlinked Person" },
							],
						},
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
							direction: "incoming",
							synchronization: "authoritative",
							relationshipSchemaSlug: "person-to-movie",
							coverage: {
								status: "source-limited",
								reason: "TVDB movie characters inventory was missing or malformed",
							},
							entities: [
								{
									name: "Actor A",
									externalId: "1",
									providerSlug: "person.tvdb",
									relationshipProperties: {
										isUncredited: false,
										character: "Hero / Villain",
										roles: ["Actor", "Director"],
										creditKinds: ["cast", "crew"],
									},
								},
								{
									name: "Actor B",
									externalId: "2",
									providerSlug: "person.tvdb",
									relationshipProperties: { roles: ["Writer"], creditKinds: ["crew"] },
								},
								{
									name: "Actor C",
									externalId: "3",
									providerSlug: "person.tvdb",
									relationshipProperties: { roles: [] },
								},
							],
						},
						{
							direction: "incoming",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "company-to-movie",
							entities: [
								{
									externalId: "5",
									name: "Studio X",
									providerSlug: "company.tvdb",
									relationshipProperties: { roles: [], roleCodes: ["studio"] },
								},
							],
						},
						{
							direction: "incoming",
							synchronization: "additive",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "movie-group-to-movie",
							entities: [
								{
									externalId: "10",
									name: "Official List",
									providerSlug: "movie-group.tvdb",
									relationshipProperties: { roles: ["Member"] },
								},
								{
									externalId: "20",
									name: "String Id List",
									providerSlug: "movie-group.tvdb",
									relationshipProperties: { roles: ["Member"] },
								},
							],
						},
					]);
					expect(result.properties).not.toHaveProperty("unlinkedCreators");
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
				reason: "TVDB movie characters inventory was missing or malformed",
			},
			companyCoverage: {
				status: "source-limited",
				reason: "TVDB movie companies inventory was missing or malformed",
			},
		},
		{
			label: "malformed inventories",
			inventories: { characters: [{}], companies: { studio: "unavailable" } },
			peopleCoverage: {
				status: "source-limited",
				reason: "TVDB movie characters inventory was missing or malformed",
			},
			companyCoverage: {
				status: "source-limited",
				reason: "TVDB movie companies inventory was missing or malformed",
			},
		},
		{
			label: "explicit empty inventories",
			peopleCoverage: { status: "complete" },
			companyCoverage: { status: "complete" },
			inventories: { companies: {}, characters: [] },
		},
	])(
		"reports full movie credit coverage for $label",
		({ inventories, peopleCoverage, companyCoverage }) => {
			const host = makeHost((_method, url) =>
				url.includes("/translations/")
					? httpSuccess({})
					: httpSuccess({ data: { name: "Movie", ...inventories } }),
			);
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
	it("applies translation name and description over the base movie fields", () => {
		const host = makeHost((_method, url) =>
			url.includes("/translations/")
				? httpSuccess({ data: { name: "Translated Name", overview: "Translated overview" } })
				: httpSuccess({ data: { year: "2020", name: "Base Name", overview: "Base overview" } }),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("Translated Name");
					expect(result.properties).toMatchObject({
						publishYear: 2020,
						description: "Translated overview",
					});
					return undefined;
				}),
			),
		);
	});
	it("falls back to the movie title key and firstAired year, and omits runtime and sourceUrl", () => {
		const host = makeHost((_method, url) =>
			url.includes("/translations/")
				? httpSuccess({})
				: httpSuccess({
						data: { averageRuntime: 0, title: "Only Title Key", firstAired: "2019-05-01" },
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
					expect(result.name).toBe("Only Title Key");
					expect(result.properties).toMatchObject({
						runtime: null,
						sourceUrl: null,
						publishYear: 2019,
						description: null,
					});
					return undefined;
				}),
			),
		);
	});
	it("deduplicates images across image, image_url, and artworks", () => {
		const host = makeHost((_method, url) =>
			url.includes("/translations/")
				? httpSuccess({})
				: httpSuccess({
						data: {
							name: "Movie",
							image: "http://a",
							image_url: "http://a",
							artworks: [
								{ image: "http://b" },
								{ image: "http://a" },
								{ type: "backdrop", image: "http://c" },
								{ type: "poster", image: "http://d" },
							],
						},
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
					expect(result.assets).toMatchObject([
						{ type: "remote", url: "http://a", purpose: "cover" },
						{ type: "remote", url: "http://b", purpose: "artwork" },
						{ type: "remote", url: "http://c", purpose: "backdrop" },
						{ type: "remote", url: "http://d", purpose: "cover" },
					]);
					return undefined;
				}),
			),
		);
	});
	it("translate uses the localized artwork from the extended payload", () => {
		const host = makeHost((_method, url) =>
			url.includes("/translations/")
				? httpSuccess({ data: { name: "Nombre", overview: "Descripción" } })
				: httpSuccess({
						data: {
							artworks: [
								{ language: "spa", image: "http://poster-es" },
								{ language: "eng", image: "http://poster-en" },
							],
						},
					}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("translate", provider.operations.translate),
				{
					name: "Movie",
					language: "es",
					properties: {},
					externalId: "1",
					entitySchemaSlug: "movie",
				},
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result).toEqual({
						name: "Nombre",
						properties: {
							description: "Descripción",
							localizedArtwork: { type: "remote", purpose: "cover", url: "http://poster-es" },
						},
					});
					return undefined;
				}),
			),
		);
	});
	it("translate still returns the translation when the details fetch fails", () => {
		const host = makeHost((_method, url) =>
			url.includes("/extended")
				? Effect.fail({ message: "boom" })
				: httpSuccess({ data: { name: "Nombre", overview: "Descripción" } }),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("translate", provider.operations.translate),
				{
					name: "Movie",
					language: "es",
					properties: {},
					externalId: "1",
					entitySchemaSlug: "movie",
				},
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result).toEqual({ name: "Nombre", properties: { description: "Descripción" } });
					return undefined;
				}),
			),
		);
	});
	it("search maps items from tvdb_id with totalItems fallback and links.next", () => {
		const host = makeHost(() =>
			httpSuccess({
				data: [{ name: "Batman", tvdb_id: "movie-1" }],
				links: { total_items: null, next: "http://next" },
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 1, pageSize: 20, query: "batman" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result).toEqual({
						details: { nextPage: 2, totalItems: 1 },
						items: [{ title: "Batman", externalId: "movie-1" }],
					});
					return undefined;
				}),
			),
		);
	});
});
