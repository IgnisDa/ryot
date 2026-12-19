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

describe("book-group.hardcover sandbox script", () => {
	it("maps series hits with book counts", () => {
		const host = makeHost(() =>
			graphqlTestResponse(hardcoverQueries.seriesSearch, {
				search: {
					results: {
						found: 1,
						hits: [
							{
								document: {
									id: "100",
									books_count: 5,
									name: "The Series",
									image: { url: "https://img/s.jpg" },
								},
							},
							{ document: { name: "", id: "101" } },
						],
					},
				},
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 1, pageSize: 20, query: "series" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.items).toEqual([
						{
							metadata: [5],
							externalId: "100",
							title: "The Series",
							imageUrl: "https://img/s.jpg",
						},
					]);
				}),
			),
		);
	});

	it("emits ordered book members preserving original positions", () => {
		const host = makeHost(() =>
			graphqlTestResponse(hardcoverQueries.seriesDetails, {
				series_by_pk: {
					books_count: 2,
					slug: "the-series",
					name: "The Series",
					description: "Series description.",
					book_series: [
						{ book: { id: 1, title: "First" } },
						{ book: null },
						{ book: { id: 3, title: "Third" } },
					],
				},
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "100" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("The Series");
					expect(result.properties).toEqual({
						parts: 2,
						description: "Series description.",
						sourceUrl: "https://hardcover.app/series/the-series",
					});
					expect(result.relatedEntityGroups).toEqual([
						{
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "book-group-to-book",
							entities: [
								{
									name: "First",
									externalId: "1",
									providerSlug: "book.hardcover",
									relationshipProperties: { order: 1 },
								},
								{
									name: "Third",
									externalId: "3",
									providerSlug: "book.hardcover",
									relationshipProperties: { order: 3 },
								},
							],
						},
					]);
				}),
			),
		);
	});
});
