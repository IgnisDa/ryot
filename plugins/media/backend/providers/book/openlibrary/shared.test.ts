import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-app/plugin-backend-sdk/testing";

import details, { manifest as detailsManifest } from "./details.sandbox";
import resolve, { manifest as resolveManifest } from "./resolve.sandbox";
import search, { manifest as searchManifest } from "./search.sandbox";
import { manifest } from "./shared";

type OpenLibraryBookHost = Pick<ScriptHost, "httpCall">;
const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });
const makeHost = (httpCall: OpenLibraryBookHost["httpCall"]) =>
	defineSandboxTestHost(manifest, { httpCall });
const execution = { metadata: {}, sandboxScriptId: "script_test" };
describe("book.openlibrary sandbox script", () => {
	it("declares one script per operation", () => {
		expect([
			[searchManifest.slug, search.operation],
			[detailsManifest.slug, details.operation],
			[resolveManifest.slug, resolve.operation],
		]).toEqual([
			["book.openlibrary.search", "search"],
			["book.openlibrary.details", "details"],
			["book.openlibrary.resolve", "resolve"],
		]);
	});
	it("maps search docs and drops docs missing a key or title", () => {
		const host = makeHost((_method, url) => {
			expect(new URL(url).host).toBe("openlibrary.org");
			return httpSuccess({
				num_found: 2,
				docs: [
					{ cover_i: 111, title: "The Work", key: "/works/OL1W", first_publish_year: 2001 },
					{ title: "", key: "/works/OL2W" },
				],
			});
		});
		return Effect.runPromise(
			runSandboxTestScript(search, { page: 1, pageSize: 20, query: "work" }, host, execution).pipe(
				Effect.map((result) => {
					expect(result.items).toEqual([
						{
							metadata: [2001],
							title: "The Work",
							externalId: "OL1W",
							imageUrl: "https://covers.openlibrary.org/b/id/111-M.jpg?default=false",
						},
					]);
					expect(result.details).toEqual({ totalItems: 2, nextPage: null });
					return undefined;
				}),
			),
		);
	});
	it("chooses the earliest custom-parsed date and resolves author names", () => {
		const host = makeHost((_method, url) => {
			if (url.includes("/editions.json")) {
				return httpSuccess({
					entries: [
						{ covers: [222], number_of_pages: 320, publish_date: "May 5, 2001" },
						{ publish_date: "1999" },
					],
				});
			}
			if (url.includes("/authors/OL1A.json")) {
				return httpSuccess({ name: "Author Name" });
			}
			return httpSuccess({
				covers: [111],
				title: "The Work",
				key: "/works/OL1W",
				description: { value: "Desc." },
				subjects: ["Fiction, Fantasy", "Best Seller"],
				authors: [{ author: { key: "/authors/OL1A" } }],
			});
		});
		return Effect.runPromise(
			runSandboxTestScript(details, { externalId: "OL1W" }, host, execution).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("The Work");
					expect(result.relatedEntityGroups).toEqual([
						{
							direction: "incoming",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "person-to-book",
							entities: [
								{
									externalId: "OL1A",
									name: "Author Name",
									providerSlug: "person.openlibrary",
									relationshipProperties: { roles: [], roleCodes: ["author"] },
								},
							],
						},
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
					expect(result.properties).toEqual({
						pages: 320,
						publishYear: 1999,
						description: "Desc.",
						sourceUrl: "https://openlibrary.org/works/OL1W/The Work",
					});
					expect(result.assets).toMatchObject([
						{
							type: "remote",
							purpose: "cover",
							url: "https://covers.openlibrary.org/b/id/111-M.jpg?default=false",
						},
						{
							type: "remote",
							purpose: "cover",
							url: "https://covers.openlibrary.org/b/id/222-M.jpg?default=false",
						},
					]);
					return undefined;
				}),
			),
		);
	});
	it("resolves ISBNs to a work id and treats 404 as unresolved", () => {
		const found = makeHost(() => httpSuccess({ works: [{ key: "/works/OL1W" }] }));
		const missing = makeHost(() => Effect.fail({ message: "not found" }));
		return Effect.runPromise(
			Effect.all([
				runSandboxTestScript(resolve, { value: "123", identifierType: "isbn" }, found, execution),
				runSandboxTestScript(resolve, { value: "999", identifierType: "isbn" }, missing, execution),
			]).pipe(
				Effect.map(([foundResult, missingResult]) => {
					expect(foundResult).toEqual({ externalId: "OL1W" });
					expect(missingResult).toEqual({ externalId: null });
					return undefined;
				}),
			),
		);
	});
});
