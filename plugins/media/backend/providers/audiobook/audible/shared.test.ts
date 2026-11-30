import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-app/plugin-backend-sdk/testing";

import details, { manifest as detailsManifest } from "./details.sandbox";
import search, { manifest as searchManifest } from "./search.sandbox";
import { manifest } from "./shared";

type AudibleAudiobookHost = Pick<ScriptHost, "httpCall">;
const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });
const makeHost = (httpCall: AudibleAudiobookHost["httpCall"]) =>
	defineSandboxTestHost(manifest, { httpCall });
const execution = { metadata: {}, sandboxScriptId: "script_test" };
describe("audiobook.audible sandbox script", () => {
	it("declares one script per operation", () => {
		expect([
			[searchManifest.slug, search.operation],
			[detailsManifest.slug, details.operation],
		]).toEqual([
			["audiobook.audible.search", "search"],
			["audiobook.audible.details", "details"],
		]);
	});
	it("deduplicates similarity buckets into related entities", () => {
		const host = makeHost((_method, requestUrl) => {
			expect(new URL(requestUrl).host).toBe("api.audible.com");
			if (requestUrl.includes("/source-book?")) {
				return httpSuccess({
					product: {
						series: [],
						authors: [],
						narrators: [],
						title: "Source",
						product_images: {},
						category_ladders: [],
						is_adult_product: false,
						runtime_length_min: 100,
						release_date: "2024-01-01",
						rating: { num_reviews: 0, overall_distribution: {} },
					},
				});
			}
			if (requestUrl.includes("similarity_type=InTheSameSeries")) {
				return httpSuccess({ similar_products: [{ asin: "book-2", title: "Series Pick" }] });
			}
			if (requestUrl.includes("similarity_type=RawSimilarities")) {
				return httpSuccess({
					similar_products: [
						{ asin: "book-2", title: "Series Pick" },
						{ asin: "book-3", title: "Similar Pick" },
					],
				});
			}
			return httpSuccess({ similar_products: [] });
		});
		return Effect.runPromise(
			runSandboxTestScript(details, { externalId: "source-book" }, host, execution).pipe(
				Effect.map((result) => {
					expect(result.relatedEntityGroups).toEqual([
						{
							entities: [],
							direction: "incoming",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "person-to-audiobook",
						},
						{
							entities: [],
							direction: "incoming",
							synchronization: "additive",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "audiobook-group-to-audiobook",
						},
						{
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "media-suggestion",
							entities: [
								{ name: "Series Pick", externalId: "book-2", providerSlug: "audiobook.audible" },
								{ name: "Similar Pick", externalId: "book-3", providerSlug: "audiobook.audible" },
							],
						},
						{
							entities: [],
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "audiobook-to-genre",
						},
					]);
					return undefined;
				}),
			),
		);
	});
	it("merges author and narrator roles and recognizes full category ladder labels", () => {
		const host = makeHost((_method, url) => {
			if (url.includes("/mixed-book?")) {
				return httpSuccess({
					product: {
						title: "Mixed",
						is_adult_product: true,
						runtime_length_min: 610.9,
						release_date: "2020-05-02T00:00:00Z",
						publisher_summary: "<p>Line one<br>Line two</p>",
						series: [{ asin: "series-1", title: "The Saga" }],
						narrators: [{ asin: "person-1", name: "Jane Doe" }],
						authors: [{ asin: "person-1", name: "Jane Doe" }, { name: "No Asin" }],
						product_images: { "2400": "https://img/big.jpg", "500": "https://img/small.jpg" },
						rating: { num_reviews: 4, overall_distribution: { display_average_rating: "4.5" } },
						category_ladders: [
							{
								ladder: [
									{ name: "Science Fiction" },
									{ name: "Fantasy" },
									{ name: "Mystery & Thriller" },
								],
							},
						],
					},
				});
			}
			return httpSuccess({ similar_products: [] });
		});
		return Effect.runPromise(
			runSandboxTestScript(details, { externalId: "mixed-book" }, host, execution).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("Mixed");
					expect(result.relatedEntityGroups?.[0]).toEqual({
						direction: "incoming",
						synchronization: "authoritative",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "person-to-audiobook",
						entities: [
							{
								name: "Jane Doe",
								externalId: "person-1",
								providerSlug: "person.audible",
								relationshipProperties: { roles: [], roleCodes: ["author", "narrator"] },
							},
						],
					});
					expect(result.relatedEntityGroups?.[1]?.entities).toEqual([
						{
							name: "The Saga",
							externalId: "series-1",
							providerSlug: "audiobook-group.audible",
							relationshipProperties: { roles: ["Member"] },
						},
					]);
					expect(result.properties).toEqual({
						isNsfw: true,
						runtime: 610,
						publishYear: 2020,
						providerRating: 90,
						publishDate: "2020-05-02",
						description: "Line one\\\nLine two",
						sourceUrl: "https://www.audible.com/pd/mixed-book",
						unlinkedCreators: [{ name: "No Asin", roleCode: "author" }],
					});
					expect(result.assets).toMatchObject([
						{ type: "remote", purpose: "cover", url: "https://img/big.jpg" },
					]);
					expect(result.relatedEntityGroups?.[3]).toEqual({
						direction: "outgoing",
						synchronization: "authoritative",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "audiobook-to-genre",
						entities: [
							{
								name: "Science Fiction",
								externalId: "science fiction",
								providerSlug: "genre.media-catalog",
							},
							{ name: "Fantasy", externalId: "fantasy", providerSlug: "genre.media-catalog" },
						],
					});
					return undefined;
				}),
			),
		);
	});
});
