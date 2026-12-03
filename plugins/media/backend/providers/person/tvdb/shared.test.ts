import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-app/plugin-backend-sdk/testing";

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
		setCachedValue: () => Effect.succeed(null),
		getCachedValue: () => Effect.succeed("Bearer test-token"),
		getPluginConfig: ({ required: keys = [] }) =>
			Effect.succeed(Object.fromEntries(keys.map((key) => [key, "test-api-key"]))),
	});

const detailsHost = (person: unknown, translation: unknown = { data: {} }) =>
	makeHost((_method, url) =>
		new URL(url).pathname.includes("/translations")
			? httpSuccess(translation)
			: httpSuccess({ data: person }),
	);

const execution = { metadata: {}, sandboxScriptId: "script_test" };

describe("person.tvdb sandbox script", () => {
	it("splits person-side characters into additive movie and show groups", () => {
		const host = detailsHost({
			name: "Person Name",
			characters: [
				{ movieId: 10, name: "Hero", peopleType: "Actor", movie: { name: "Film A" } },
				{ movie_id: 10, name: "Villain", people_type: "Director" },
				{ movieId: 10, name: "Hero", peopleType: "Actor" },
				{ seriesId: 20, name: "Hero", peopleType: "Writer", series: { name: "Show B" } },
				{ series_id: 20, name: "Villain", people_type: "Producer" },
				{ seriesId: 20, name: "Hero", peopleType: "Writer" },
				{ series_id: 30 },
				{ name: "  ", seriesId: 40, peopleType: "Actor" },
			],
		});

		return runSandboxTestScript(
			providerTestOperation("details", provider.operations.details),
			{ externalId: "1" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.relatedEntityGroups).toEqual([
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "person-to-movie",
						entities: [
							{
								name: "Film A",
								externalId: "10",
								providerSlug: "movie.tvdb",
								relationshipProperties: {
									isUncredited: false,
									character: "Hero / Villain",
									roles: ["Actor", "Director"],
									creditKinds: ["cast", "crew"],
								},
							},
						],
					},
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "person-to-show",
						entities: [
							{
								name: "Show B",
								externalId: "20",
								providerSlug: "show.tvdb",
								relationshipProperties: {
									creditKinds: ["crew"],
									character: "Hero / Villain",
									roles: ["Writer", "Producer"],
								},
							},
							{
								externalId: "30",
								name: "Loading...",
								providerSlug: "show.tvdb",
								relationshipProperties: { roles: [] },
							},
							{
								externalId: "40",
								name: "Loading...",
								providerSlug: "show.tvdb",
								relationshipProperties: { roles: ["Actor"], creditKinds: ["cast"] },
							},
						],
					},
				]);
				return undefined;
			}),
			Effect.runPromise,
		);
	});

	it("maps gender, biography description fallback, dates, and slug sourceUrl", () => {
		const host = detailsHost({
			name: "P",
			gender: 2,
			slug: "john-doe",
			birth: "1980-01-01",
			death: "2020-01-01",
			birthPlace: "New York",
			image: "http://img/1.jpg",
			biographies: [{ biography: "Bio text" }],
		});

		return runSandboxTestScript(
			providerTestOperation("details", provider.operations.details),
			{ externalId: "5" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.name).toBe("P");
				expect(result.properties).toEqual({
					gender: "Female",
					alternateNames: [],
					birthPlace: "New York",
					birthDate: "1980-01-01",
					deathDate: "2020-01-01",
					description: "Bio text",
					sourceUrl: "https://www.thetvdb.com/people/john-doe",
					images: [{ type: "remote", purpose: "profile", url: "http://img/1.jpg" }],
				});
				return undefined;
			}),
			Effect.runPromise,
		);
	});

	it("falls back to id sourceUrl and null gender, honoring translation overrides", () => {
		const host = detailsHost(
			{ name: "P", gender: 99, biographies: [{ biography: "Bio" }] },
			{ data: { name: "Trans Name", overview: "Trans desc" } },
		);

		return runSandboxTestScript(
			providerTestOperation("details", provider.operations.details),
			{ externalId: "5" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.name).toBe("Trans Name");
				expect(result.properties).toMatchObject({
					gender: null,
					birthDate: null,
					deathDate: null,
					birthPlace: null,
					description: "Trans desc",
					sourceUrl: "https://www.thetvdb.com/people/5",
				});
				return undefined;
			}),
			Effect.runPromise,
		);
	});

	it("returns the primary translation name and description", () => {
		const host = makeHost(() =>
			httpSuccess({
				data: [
					{ name: "First", isPrimary: false, overview: "First desc" },
					{ name: "Primary", isPrimary: true, overview: "Primary desc" },
				],
			}),
		);

		return runSandboxTestScript(
			providerTestOperation("translate", provider.operations.translate),
			{
				name: "Person",
				language: "es",
				properties: {},
				externalId: "5",
				entitySchemaSlug: "person",
			},
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result).toEqual({ name: "Primary", properties: { description: "Primary desc" } });
				return undefined;
			}),
			Effect.runPromise,
		);
	});

	it("rejects a non-numeric external id in translate", () => {
		const host = makeHost(() => httpSuccess({ data: {} }));
		return expect(
			Effect.runPromise(
				runSandboxTestScript(
					providerTestOperation("translate", provider.operations.translate),
					{
						name: "Person",
						language: "es",
						properties: {},
						externalId: "abc",
						entitySchemaSlug: "person",
					},
					host,
					execution,
				),
			),
		).rejects.toThrow("externalId must be a numeric TVDB person ID");
	});

	it("maps search results from tvdb_id and name only", () => {
		const host = makeHost(() =>
			httpSuccess({
				links: { total_items: 1 },
				data: [
					{ tvdb_id: "12345", name: "John Doe" },
					{ tvdb_id: "999", title: "Should Not Appear" },
				],
			}),
		);

		return runSandboxTestScript(
			providerTestOperation("search", provider.operations.search),
			{ page: 1, pageSize: 20, query: "John" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.items).toEqual([{ title: "John Doe", externalId: "12345" }]);
				expect(result.details).toEqual({ totalItems: 1, nextPage: null });
				return undefined;
			}),
			Effect.runPromise,
		);
	});
});
