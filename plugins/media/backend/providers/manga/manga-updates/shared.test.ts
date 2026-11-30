import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-app/plugin-backend-sdk/testing";

import details, { manifest as detailsManifest } from "./details.sandbox";
import search, { manifest as searchManifest } from "./search.sandbox";
import { manifest } from "./shared";

type MangaUpdatesMangaHost = Pick<ScriptHost, "httpCall">;
const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });
const makeHost = (httpCall: MangaUpdatesMangaHost["httpCall"]) =>
	defineSandboxTestHost(manifest, { httpCall });
const execution = { metadata: {}, sandboxScriptId: "script_test" };
describe("manga.manga-updates sandbox script", () => {
	it("declares one script per operation", () => {
		expect([
			[searchManifest.slug, search.operation],
			[detailsManifest.slug, details.operation],
		]).toEqual([
			["manga.manga-updates.search", "search"],
			["manga.manga-updates.details", "details"],
		]);
	});
	it("keeps recommendation and related-series entities", () => {
		const host = makeHost((_method, requestUrl) => {
			if (requestUrl.endsWith("/series/1")) {
				return httpSuccess({
					genres: [],
					status: null,
					series_id: 1,
					title: "Source",
					recommendations: [{ series_id: 2 }],
					related_series: [{ related_series_id: 3 }],
				});
			}
			if (requestUrl.endsWith("/series/2")) {
				return httpSuccess({ series_id: 2, title: "Recommendation" });
			}
			return httpSuccess({ series_id: 3, title: "Related" });
		});
		return Effect.runPromise(
			runSandboxTestScript(details, { externalId: "1" }, host, execution).pipe(
				Effect.map((result) => {
					expect(result.relatedEntityGroups).toEqual([
						{
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "media-suggestion",
							entities: [
								{ externalId: "2", name: "Recommendation", providerSlug: "manga.manga-updates" },
								{ name: "Related", externalId: "3", providerSlug: "manga.manga-updates" },
							],
						},
						{
							entities: [],
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "manga-to-genre",
						},
					]);
					return undefined;
				}),
			),
		);
	});
	it("extracts volumes and production status from the HTML status field", () => {
		const host = makeHost((_method, url) =>
			url.endsWith("/series/7")
				? httpSuccess({
						series_id: 7,
						year: "2004",
						title: "Source",
						latest_chapter: 120,
						bayesian_rating: 8.53,
						description: "A story",
						genres: [{ genre: "Action" }],
						categories: [{ category: "Isekai" }],
						url: "https://www.mangaupdates.com/series/source",
						status: "12 Volumes (Ongoing)<br>6 Volumes (English)",
						image: { url: { original: "https://img/cover.jpg" } },
					})
				: httpSuccess({}),
		);
		return Effect.runPromise(
			runSandboxTestScript(details, { externalId: "7" }, host, execution).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("Source");
					expect(result.properties).toEqual({
						volumes: 12,
						chapters: 120,
						publishYear: 2004,
						providerRating: 85.3,
						description: "A story",
						productionStatus: "Ongoing",
						sourceUrl: "https://www.mangaupdates.com/series/source",
					});
					expect(result.assets).toMatchObject([
						{ type: "remote", purpose: "cover", url: "https://img/cover.jpg" },
					]);
					expect(result.relatedEntityGroups?.[1]).toEqual({
						direction: "outgoing",
						synchronization: "authoritative",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "manga-to-genre",
						entities: [
							{ name: "Action", externalId: "action", providerSlug: "genre.media-catalog" },
						],
					});
					return undefined;
				}),
			),
		);
	});
	it("maps search hits and skips failed suggestion lookups", () => {
		const host = makeHost((_method, url) => {
			const requestUrl = new URL(url);
			expect(requestUrl.host).toBe("api.mangaupdates.com");
			expect(requestUrl.pathname).toBe("/v1/series/search");
			return httpSuccess({
				total_hits: 25,
				results: [
					{
						hit_title: "Hit Title",
						record: {
							year: "2019",
							series_id: 9,
							title: "Record Title",
							image: { url: { original: "https://img/9.jpg" } },
						},
					},
					{ record: { series_id: 10 } },
					{ hit_title: "No Record" },
				],
			});
		});
		return Effect.runPromise(
			runSandboxTestScript(search, { page: 1, query: "hit", pageSize: 20 }, host, execution).pipe(
				Effect.map((result) => {
					expect(result.items).toEqual([
						{
							externalId: "9",
							metadata: [2019],
							title: "Hit Title",
							imageUrl: "https://img/9.jpg",
						},
					]);
					expect(result.details).toEqual({ nextPage: 2, totalItems: 25 });
					return undefined;
				}),
			),
		);
	});
});
