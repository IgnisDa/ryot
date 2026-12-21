import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";

import provider from "./provider.sandbox";
import { details } from "./shared";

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
			],
		});

		return runSandboxTestScript(
			providerTestOperation("details", details),
			{ externalId: "1" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.relatedEntityGroups).toMatchObject([
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "person-to-movie",
						entities: [
							{
								externalId: "10",
								providerSlug: "movie.tvdb",
								relationshipProperties: {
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
								externalId: "20",
								providerSlug: "show.tvdb",
								relationshipProperties: {
									creditKinds: ["crew"],
									character: "Hero / Villain",
									roles: ["Writer", "Producer"],
								},
							},
							{ externalId: "30", providerSlug: "show.tvdb" },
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
			providerTestOperation("details", details),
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
			providerTestOperation("details", details),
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
});
