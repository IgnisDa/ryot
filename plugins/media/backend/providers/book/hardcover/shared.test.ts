import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-app/plugin-backend-sdk/testing";

import details, { manifest as detailsManifest } from "./details.sandbox";
import resolve, { manifest as resolveManifest } from "./resolve.sandbox";
import search, { manifest as searchManifest } from "./search.sandbox";
import { manifest } from "./shared";

type HardcoverBookHost = Pick<ScriptHost, "httpCall" | "getPluginConfig">;
const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });
const makeHost = (httpCall: HardcoverBookHost["httpCall"]) =>
	defineSandboxTestHost(manifest, {
		httpCall,
		getPluginConfig: ({ required: keys = [] }) =>
			Effect.succeed(Object.fromEntries(keys.map((key) => [key, "hardcover-key"]))),
	});
const execution = { metadata: {}, sandboxScriptId: "script_test" };
describe("book.hardcover sandbox script", () => {
	it("declares one script per operation", () => {
		expect([
			[searchManifest.slug, search.operation],
			[detailsManifest.slug, details.operation],
			[resolveManifest.slug, resolve.operation],
		]).toEqual([
			["book.hardcover.search", "search"],
			["book.hardcover.details", "details"],
			["book.hardcover.resolve", "resolve"],
		]);
	});
	it("maps search hits and drops documents missing an id or title", () => {
		const host = makeHost((_method, url) => {
			expect(new URL(url).host).toBe("api.hardcover.app");
			return httpSuccess({
				data: {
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
								{ document: { id: "b2", title: "" } },
								{ document: { title: "No Id" } },
							],
						},
					},
				},
			});
		});
		return Effect.runPromise(
			runSandboxTestScript(search, { page: 1, pageSize: 20, query: "book" }, host, execution).pipe(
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
					return undefined;
				}),
			),
		);
	});
	it("groups contributors, publishers and series, merging duplicate contributor roles", () => {
		const host = makeHost(() =>
			httpSuccess({
				data: {
					books_by_pk: {
						id: "42",
						pages: 300,
						slug: "the-book",
						title: "The Book",
						release_year: 2020,
						description: "A book.",
						release_date: "2020-01-01",
						image: { url: "https://img/cover.jpg" },
						images: [{ url: "https://img/alt.jpg" }],
						cached_tags: { Genre: [{ tag: "science fiction" }, { tag: "ADVENTURE" }] },
						book_series: [
							{
								series: { id: 100, name: "The Series" },
								publisher: { id: 200, name: "Pub House" },
							},
						],
						contributions: [
							{ author_id: 7, contribution: "Author", author: { name: "Jane Doe" } },
							{ author_id: 7, contribution: "Editor", author: { name: "Jane Doe" } },
						],
					},
				},
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(details, { externalId: "42" }, host, execution).pipe(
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
									relationshipProperties: { roles: ["Author", "Editor"] },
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
					return undefined;
				}),
			),
		);
	});
});
