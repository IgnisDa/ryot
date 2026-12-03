import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-app/plugin-backend-sdk/testing";

import provider from "./provider.sandbox";
import { details } from "./shared";

type HardcoverPersonHost = Pick<ScriptHost, "httpCall" | "getPluginConfig">;

const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });

const makeHost = (httpCall: HardcoverPersonHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, {
		httpCall,
		getPluginConfig: ({ required: keys = [] }) =>
			Effect.succeed(Object.fromEntries(keys.map((key) => [key, "hardcover-key"]))),
	});

const execution = { metadata: {}, sandboxScriptId: "script_test" };

describe("person.hardcover sandbox script", () => {
	it("maps author hits and drops documents missing a name", () => {
		const host = makeHost(() =>
			httpSuccess({
				data: {
					search: {
						results: {
							found: 1,
							hits: [
								{ document: { id: "7", name: "Jane Doe", image: { url: "https://img/j.jpg" } } },
								{ document: { id: "8" } },
							],
						},
					},
				},
			}),
		);

		return runSandboxTestScript(
			providerTestOperation("search", provider.operations.search),
			{ page: 1, pageSize: 20, query: "jane" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.items).toEqual([
					{ externalId: "7", title: "Jane Doe", imageUrl: "https://img/j.jpg" },
				]);
				return undefined;
			}),
			Effect.runPromise,
		);
	});

	it("emits authored books, website, alternate names and dates", () => {
		const host = makeHost(() =>
			httpSuccess({
				data: {
					authors_by_pk: {
						id: "7",
						bio: "Bio.",
						name: "Jane Doe",
						slug: "jane-doe",
						death_date: null,
						born_date: "1970-01-01",
						image: { url: "https://img/j.jpg" },
						alternate_names: ["J. Doe", "Janey"],
						links: [{ url: "https://jane.example" }],
						contributions: [{ contribution: "Author", book: { id: 42, title: "The Book" } }],
					},
				},
			}),
		);

		return runSandboxTestScript(
			providerTestOperation("details", details),
			{ externalId: "7" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.name).toBe("Jane Doe");
				expect(result.relatedEntityGroups).toEqual([
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "person-to-book",
						entities: [
							{
								name: "The Book",
								externalId: "42",
								providerSlug: "book.hardcover",
								relationshipProperties: { roles: ["Author"] },
							},
						],
					},
				]);
				expect(result.properties).toEqual({
					deathDate: null,
					description: "Bio.",
					birthDate: "1970-01-01",
					website: "https://jane.example",
					alternateNames: ["J. Doe", "Janey"],
					sourceUrl: "https://hardcover.app/authors/jane-doe",
					images: [{ type: "remote", purpose: "profile", url: "https://img/j.jpg" }],
				});
				return undefined;
			}),
			Effect.runPromise,
		);
	});
});
