import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	defineSandboxTestHost,
	graphqlTestResponse,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { hardcoverQueries } from "../../../lib/vendors/hardcover";
import { hardcoverTestConfig } from "../../../lib/vendors/hardcover.test-support";
import provider from "./provider.sandbox";

const makeHost = (httpCall: ScriptHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, { httpCall, getPluginConfig: hardcoverTestConfig });
const execution = { metadata: {}, sandboxScriptId: "script_test" };

describe("person.hardcover sandbox script", () => {
	it("maps author hits and drops documents with a blank name", () => {
		const host = makeHost(() =>
			graphqlTestResponse(hardcoverQueries.authorSearch, {
				search: {
					results: {
						found: 2,
						hits: [
							{ document: { id: "7", name: "Jane Doe", image: { url: "https://img/j.jpg" } } },
							{ document: { id: "8", name: "", image: null } },
						],
					},
				},
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 1, pageSize: 20, query: "jane" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.items).toEqual([
						{ externalId: "7", title: "Jane Doe", imageUrl: "https://img/j.jpg" },
					]);
				}),
			),
		);
	});

	it("emits authored books, website, alternate names and dates", () => {
		const host = makeHost(() =>
			graphqlTestResponse(hardcoverQueries.authorDetails, {
				authors_by_pk: {
					bio: "Bio.",
					name: "Jane Doe",
					slug: "jane-doe",
					death_date: null,
					born_date: "1970-01-01",
					image: { url: "https://img/j.jpg" },
					alternate_names: ["J. Doe", " ", "Janey"],
					links: [{ url: null }, { url: "https://jane.example" }],
					contributions: [
						{ contribution: "Author", book: { id: 42, title: "The Book" } },
						{ book: null, contribution: null },
					],
				},
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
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
					});
					expect(result.assets).toMatchObject([
						{ type: "remote", purpose: "profile", url: "https://img/j.jpg" },
					]);
				}),
			),
		);
	});
});
