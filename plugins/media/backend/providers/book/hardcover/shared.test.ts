import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	defineSandboxTestHost,
	graphqlTestRequest,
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

describe("book.hardcover sandbox script", () => {
	it("maps search hits and drops documents with a blank title", () => {
		const host = makeHost((_method, url, options) => {
			expect(new URL(url).host).toBe("api.hardcover.app");
			expect(options?.headers?.["Authorization"]).toBe("hardcover-key");
			expect(graphqlTestRequest(options)?.variables).toEqual({
				page: 1,
				perPage: 20,
				query: "book",
			});
			return graphqlTestResponse(hardcoverQueries.bookSearch, {
				search: {
					results: {
						found: 3,
						hits: [
							{
								document: {
									id: "b1",
									title: "Book One",
									release_year: 2020,
									image: { url: "https://img/1.jpg" },
								},
							},
							{ document: { id: "b2", title: " " } },
						],
					},
				},
			});
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 1, pageSize: 20, query: "book" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.items).toEqual([
						{
							metadata: [2020],
							externalId: "b1",
							title: "Book One",
							imageUrl: "https://img/1.jpg",
						},
					]);
					expect(result.details).toEqual({ totalItems: 3, nextPage: null });
				}),
			),
		);
	});

	it("groups contributors, the edition's publisher and series, merging duplicate contributor roles", () => {
		const host = makeHost(() =>
			graphqlTestResponse(hardcoverQueries.bookDetails, {
				books_by_pk: {
					id: 42,
					pages: 300,
					slug: "the-book",
					title: "The Book",
					release_year: 2020,
					description: "A book.",
					release_date: "2020-01-01",
					image: { url: "https://img/cover.jpg" },
					default_physical_edition: { publisher: { id: 200, name: "Pub House" } },
					images: [{ url: "https://img/alt.jpg" }, { url: "https://img/cover.jpg" }],
					cached_tags: { Genre: [{ tag: "science fiction" }, { tag: "ADVENTURE" }] },
					book_series: [{ series: { id: 100, name: "The Series" } }, { series: null }],
					contributions: [
						{ author_id: 7, contribution: null, author: { name: "Jane Doe" } },
						{ author_id: 7, contribution: "Editor", author: { name: "Jane Doe" } },
					],
				},
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "42" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("The Book");
					expect(result.relatedEntityGroups).toEqual([
						{
							direction: "incoming",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "person-to-book",
							entities: [
								{
									externalId: "7",
									name: "Jane Doe",
									providerSlug: "person.hardcover",
									relationshipProperties: { roles: ["Editor"], roleCodes: ["author"] },
								},
							],
						},
						{
							direction: "incoming",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "company-to-book",
							entities: [
								{
									name: "Pub House",
									externalId: "200",
									providerSlug: "company.hardcover",
									relationshipProperties: { roles: [], roleCodes: ["publisher"] },
								},
							],
						},
						{
							direction: "incoming",
							synchronization: "additive",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "book-group-to-book",
							entities: [
								{
									externalId: "100",
									name: "The Series",
									providerSlug: "book-group.hardcover",
									relationshipProperties: { roles: ["Member"] },
								},
							],
						},
						{
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "book-to-genre",
							entities: [
								{
									name: "Science Fiction",
									externalId: "science fiction",
									providerSlug: "genre.media-catalog",
								},
								{ name: "Adventure", externalId: "adventure", providerSlug: "genre.media-catalog" },
							],
						},
					]);
					expect(result.properties).toEqual({
						pages: 300,
						publishYear: 2020,
						unlinkedCreators: [],
						description: "A book.",
						publishDate: "2020-01-01",
						sourceUrl: "https://hardcover.app/books/the-book",
					});
					expect(result.assets).toMatchObject([
						{ type: "remote", purpose: "cover", url: "https://img/cover.jpg" },
						{ type: "remote", purpose: "cover", url: "https://img/alt.jpg" },
					]);
				}),
			),
		);
	});

	it("resolves an ISBN to the book of its first matching edition", () => {
		const host = makeHost((_method, _url, options) => {
			expect(graphqlTestRequest(options)?.variables).toEqual({ isbn: "9780747532699" });
			return graphqlTestResponse(hardcoverQueries.bookByIsbn, { editions: [{ book_id: 328491 }] });
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("resolve", provider.operations.resolve),
				{ identifierType: "isbn", value: "9780747532699" },
				host,
				execution,
			).pipe(Effect.map((result) => expect(result).toEqual({ externalId: "328491" }))),
		);
	});
});
