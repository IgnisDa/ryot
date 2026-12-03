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

type HardcoverBookGroupHost = Pick<ScriptHost, "httpCall" | "getPluginConfig">;

const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });

const makeHost = (httpCall: HardcoverBookGroupHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, {
		httpCall,
		getPluginConfig: ({ required: keys = [] }) =>
			Effect.succeed(Object.fromEntries(keys.map((key) => [key, "hardcover-key"]))),
	});

const execution = { metadata: {}, sandboxScriptId: "script_test" };

describe("book-group.hardcover sandbox script", () => {
	it("maps series hits with book counts", () => {
		const host = makeHost(() =>
			httpSuccess({
				data: {
					search: {
						results: {
							found: 1,
							hits: [
								{
									document: {
										id: 100,
										books_count: 5,
										name: "The Series",
										image: { url: "https://img/s.jpg" },
									},
								},
								{ document: { id: 101 } },
							],
						},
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
			httpSuccess({
				data: {
					series_by_pk: {
						id: 100,
						books_count: 2,
						slug: "the-series",
						name: "The Series",
						description: "Series description.",
						book_series: [
							{ book: { id: 1, title: "First" } },
							{ book: { title: "Missing Id" } },
							{ book: { id: 3, title: "Third" } },
						],
					},
				},
			}),
		);

		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", details),
				{ externalId: "100" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("The Series");
					expect(result.properties).toEqual({
						parts: 2,
						images: [],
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
