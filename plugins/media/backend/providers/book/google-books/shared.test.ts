import { describe, expect } from "bun:test";

import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-app/plugin-backend-sdk/testing";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import provider from "./provider.sandbox";

type GoogleBooksHost = Pick<ScriptHost, "httpCall" | "getPluginConfig">;

const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });

const makeHost = (httpCall: GoogleBooksHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, {
		httpCall,
		getPluginConfig: ({ required: keys = [] }) =>
			Effect.succeed(Object.fromEntries(keys.map((key) => [key, "google-key"]))),
	});

const execution = { metadata: {}, sandboxScriptId: "script_test" };

describe("book.google-books sandbox script", () => {
	it("preserves mixed formatting and removes unsafe description links", () => {
		const host = makeHost(() =>
			httpSuccess({
				volumeInfo: {
					title: "Mixed",
					description:
						'<p>A <strong>story</strong> with <a href="/work">details</a>.</p>\n\n*Next* <a href="javascript:alert(1)">read</a>',
				},
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "mixed" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.properties).toMatchObject({
						description:
							"A **story** with [details](https://books.google.com/work).\n\n*Next* read",
					});
				}),
			),
		);
	});

	it("maps volumes and drops entries missing an id or title", () => {
		const host = makeHost((_method, url) => {
			const requestUrl = new URL(url);
			expect(requestUrl.host).toBe("www.googleapis.com");
			expect(requestUrl.pathname).toBe("/books/v1/volumes");
			expect(requestUrl.searchParams.get("q")).toBe("intitle:g");
			return httpSuccess({
				totalItems: 2,
				items: [
					{
						id: "g1",
						volumeInfo: {
							title: "G Book",
							publishedDate: "2010-06-01",
							imageLinks: { thumbnail: "https://img/t.jpg" },
						},
					},
					{ id: "g2", volumeInfo: { title: "" } },
				],
			});
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 1, query: "g", pageSize: 20 },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.items).toEqual([
						{ title: "G Book", metadata: [2010], externalId: "g1", imageUrl: "https://img/t.jpg" },
					]);
					expect(result.details).toEqual({ totalItems: 2, nextPage: null });
					return undefined;
				}),
			),
		);
	});

	it("passes raw search queries when requested", () => {
		const host = makeHost((_method, url) => {
			expect(new URL(url).searchParams.get("q")).toBe("isbn:9781234567890");
			return httpSuccess({ items: [], totalItems: 0 });
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 1, pageSize: 20, query: "isbn:9781234567890", options: { passRawQuery: true } },
				host,
				execution,
			),
		);
	});
	it.live(
		"rejects invalid search options",
		() =>
			Effect.gen(function* () {
				const host = makeHost(() => httpSuccess({ items: [], totalItems: 0 }));

				expect(
					yield* Effect.flip(
						runSandboxTestScript(
							providerTestOperation("search", provider.operations.search),
							{ page: 1, pageSize: 20, query: "book", options: { passRawQuery: "yes" } },
							host,
							execution,
						),
					),
				).toBeDefined();
				expect(
					yield* Effect.flip(
						runSandboxTestScript(
							providerTestOperation("search", provider.operations.search),
							{ page: 1, pageSize: 20, query: "book", options: { unsupported: true } },
							host,
							execution,
						),
					),
				).toBeDefined();
			}),
		testTimeout,
	);

	it("maps categories, unlinked creators, images and pages on details", () => {
		const host = makeHost(() =>
			httpSuccess({
				id: "g1",
				volumeInfo: {
					pageCount: 250,
					title: "G Book",
					publisher: "Pub",
					description: "Desc.",
					authors: ["Author A"],
					publishedDate: "2010-06-01",
					mainCategory: "Best Seller",
					categories: ["Fiction / Fantasy"],
					imageLinks: { small: "https://img/s.jpg", thumbnail: "https://img/t.jpg" },
				},
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "g1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("G Book");
					expect(result.properties).toEqual({
						pages: 250,
						publishYear: 2010,
						description: "Desc.",
						sourceUrl: "https://www.google.co.in/books/edition/G Book/g1",
						unlinkedCreators: [
							{ name: "Author A", roleCode: "author" },
							{ name: "Pub", roleCode: "publisher" },
						],
					});
					expect(result.assets).toMatchObject([
						{ type: "remote", purpose: "cover", url: "https://img/t.jpg" },
						{ type: "remote", purpose: "cover", url: "https://img/s.jpg" },
					]);
					expect(result.relatedEntityGroups).toEqual([
						{
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "book-to-genre",
							entities: [
								{ name: "Fiction", externalId: "fiction", providerSlug: "genre.media-catalog" },
								{ name: "Fantasy", externalId: "fantasy", providerSlug: "genre.media-catalog" },
							],
						},
					]);
					return undefined;
				}),
			),
		);
	});

	it("resolves ISBNs to a volume id and null when absent", () => {
		const found = makeHost(() => httpSuccess({ items: [{ id: "g1" }] }));
		const missing = makeHost(() => httpSuccess({ items: [] }));
		return Effect.runPromise(
			Effect.all([
				runSandboxTestScript(
					providerTestOperation("resolve", provider.operations.resolve),
					{ value: "123", identifierType: "isbn" },
					found,
					execution,
				),
				runSandboxTestScript(
					providerTestOperation("resolve", provider.operations.resolve),
					{ value: "999", identifierType: "isbn" },
					missing,
					execution,
				),
			]).pipe(
				Effect.map(([foundResult, missingResult]) => {
					expect(foundResult).toEqual({ externalId: "g1" });
					expect(missingResult).toEqual({ externalId: null });
					return undefined;
				}),
			),
		);
	});
});
