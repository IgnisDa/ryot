import { describe, expect, it } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";

import {
	httpTextOrJson,
	makeProviderTestHost,
	providerCache,
	providerConfig,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import provider from "./provider.sandbox";

const makeHost = makeProviderTestHost(provider.manifest, {
	...providerCache("Bearer test-token"),
	getPluginConfig: providerConfig("test-api-key"),
});
describe("movie.tvdb sandbox script", () => {
	it("maps only official lists, merges duplicate person roles, and preserves group order", () => {
		const host = makeHost((_method, url) =>
			url.includes("/translations/")
				? httpTextOrJson({})
				: httpTextOrJson({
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
			runProviderTest("details", provider.operations.details, { externalId: "1" }, host).pipe(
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
					? httpTextOrJson({})
					: httpTextOrJson({ data: { name: "Movie", ...inventories } }),
			);
			return Effect.runPromise(
				runProviderTest("details", provider.operations.details, { externalId: "1" }, host).pipe(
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
				? httpTextOrJson({ data: { name: "Translated Name", overview: "Translated overview" } })
				: httpTextOrJson({ data: { year: "2020", name: "Base Name", overview: "Base overview" } }),
		);
		return Effect.runPromise(
			runProviderTest("details", provider.operations.details, { externalId: "1" }, host).pipe(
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
				? httpTextOrJson({})
				: httpTextOrJson({
						data: { averageRuntime: 0, title: "Only Title Key", firstAired: "2019-05-01" },
					}),
		);
		return Effect.runPromise(
			runProviderTest("details", provider.operations.details, { externalId: "1" }, host).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("Only Title Key");
					expect(result.properties).toMatchObject({
						runtime: null,
						sourceUrl: null,
						publishYear: 2019,
						description: null,
						publishDate: "2019-05-01",
					});
					return undefined;
				}),
			),
		);
	});
	it("deduplicates images across image, image_url, and artworks", () => {
		const host = makeHost((_method, url) =>
			url.includes("/translations/")
				? httpTextOrJson({})
				: httpTextOrJson({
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
			runProviderTest("details", provider.operations.details, { externalId: "1" }, host).pipe(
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
	it("translate still returns the translation when the details fetch fails", () => {
		const host = makeHost((_method, url) =>
			url.includes("/extended")
				? Effect.fail({ message: "boom" })
				: httpTextOrJson({ data: { name: "Nombre", overview: "Descripción" } }),
		);
		return Effect.runPromise(
			runProviderTest(
				"translate",
				provider.operations.translate,
				{
					name: "Movie",
					language: "es",
					properties: {},
					externalId: "1",
					entitySchemaSlug: "movie",
				},
				host,
			).pipe(
				Effect.map((result) => {
					expect(result).toEqual({ name: "Nombre", properties: { description: "Descripción" } });
					return undefined;
				}),
			),
		);
	});
});
