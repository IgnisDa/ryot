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

type MangaUpdatesPersonHost = Pick<ScriptHost, "httpCall">;

const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });

const makeHost = (httpCall: MangaUpdatesPersonHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, { httpCall });

const execution = { metadata: {}, sandboxScriptId: "script_test" };

describe("person.manga-updates sandbox script", () => {
	it("formats valid birthdays and emits authored series relationships", () => {
		const host = makeHost((method, url) => {
			if (method === "POST") {
				expect(url).toContain("/authors/4/series");
				return httpSuccess({
					series_list: [
						{ series_id: 11, title: "Series A" },
						{ series_id: 12 },
						{ title: "No Id" },
					],
				});
			}
			return httpSuccess({
				id: 4,
				gender: "Female",
				name: "Author Name",
				birthplace: "Osaka, Japan",
				birthday: { day: 7, month: 3, year: 1980 },
				image: { url: { original: "https://img/author.jpg" } },
			});
		});

		return runSandboxTestScript(
			providerTestOperation("details", details),
			{ externalId: "4" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.name).toBe("Author Name");
				expect(result.relatedEntityGroups).toEqual([
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "person-to-manga",
						entities: [
							{
								name: "Series A",
								externalId: "11",
								providerSlug: "manga.manga-updates",
								relationshipProperties: { roles: [], roleCodes: ["author"] },
							},
							{
								externalId: "12",
								name: "Loading...",
								providerSlug: "manga.manga-updates",
								relationshipProperties: { roles: [], roleCodes: ["author"] },
							},
						],
					},
				]);
				expect(result.properties).toEqual({
					gender: "Female",
					description: null,
					alternateNames: [],
					birthDate: "1980-03-07",
					birthPlace: "Osaka, Japan",
					sourceUrl: "https://www.mangaupdates.com/authors/4",
					images: [{ type: "remote", purpose: "profile", url: "https://img/author.jpg" }],
				});
				return undefined;
			}),
			Effect.runPromise,
		);
	});
});
