import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-app/plugin-backend-sdk/testing";

import { mediaFailureMessage } from "../../../lib/error-message";
import details, { manifest as detailsManifest } from "./details.sandbox";
import search, { manifest as searchManifest } from "./search.sandbox";
import { manifest } from "./shared";

type VndbHost = Pick<ScriptHost, "httpCall">;
const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });
const makeHost = (httpCall: VndbHost["httpCall"]) => defineSandboxTestHost(manifest, { httpCall });
const execution = { metadata: {}, sandboxScriptId: "script_test" };
describe("visual-novel.vndb sandbox script", () => {
	it("keeps VNDB spoilers concealed and resolves BBCode links", () => {
		const host = makeHost(() =>
			httpSuccess({
				results: [
					{
						id: "v17",
						title: "Mystery",
						description:
							"[b]Story[/b] [spoiler]hidden [i]ending[/i][/spoiler] [url=/v4]related[/url]",
					},
				],
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(details, { externalId: "v17" }, host, execution).pipe(
				Effect.map((result) => {
					expect(result.properties).toMatchObject({
						description: "**Story** :spoiler[hidden *ending*] [related](https://vndb.org/v4)",
					});
				}),
			),
		);
	});
	it("declares a script for each operation", () => {
		expect([
			[searchManifest.slug, search.operation],
			[detailsManifest.slug, details.operation],
		]).toEqual([
			["visual-novel.vndb.search", "search"],
			["visual-novel.vndb.details", "details"],
		]);
	});
	it("maps VN search hits and drops entries missing an id or title", () => {
		const host = makeHost((_method, url) => {
			const requestUrl = new URL(url);
			expect(requestUrl.host).toBe("api.vndb.org");
			expect(requestUrl.pathname).toBe("/kana/vn");
			return httpSuccess({
				count: 3,
				more: true,
				results: [
					{
						id: "v17",
						title: "Ever17",
						released: "2002-08-29",
						image: { url: "https://i/17.jpg" },
					},
					{ id: "v18", title: "Partial", released: "2005" },
					{ id: "v19", title: "" },
					{ title: "No Id" },
				],
			});
		});
		return Effect.runPromise(
			runSandboxTestScript(search, { page: 1, pageSize: 20, query: "ever" }, host, execution).pipe(
				Effect.map((result) => {
					expect(result.items).toEqual([
						{ title: "Ever17", metadata: [2002], externalId: "v17", imageUrl: "https://i/17.jpg" },
						{ title: "Partial", metadata: [2005], externalId: "v18" },
					]);
					expect(result.details).toEqual({ nextPage: 2, totalItems: 3 });
					return undefined;
				}),
			),
		);
	});
	it("groups developers into a company related-entity group and maps VN properties", () => {
		const host = makeHost(() =>
			httpSuccess({
				results: [
					{
						id: "v17",
						rating: 85.5,
						devstatus: 0,
						title: "Ever17",
						length_minutes: 3000,
						released: "2002-08-29",
						description: "A time-loop mystery.",
						image: { url: "https://i/cover.jpg" },
						tags: [{ name: "Mystery" }, { name: "Science Fiction" }, { name: "" }],
						developers: [
							{ id: "p1", name: "KID" },
							{ id: "p1", name: "KID" },
							{ id: "p2", name: "" },
						],
						screenshots: [
							{ url: "https://i/shot1.jpg" },
							{ url: "https://i/shot1.jpg" },
							{ url: "https://i/shot2.jpg" },
						],
					},
				],
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(details, { externalId: "v17" }, host, execution).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("Ever17");
					expect(result.relatedEntityGroups).toEqual([
						{
							direction: "incoming",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "person-to-visual-novel",
							entities: [
								{
									name: "KID",
									externalId: "p1",
									providerSlug: "person.vndb",
									relationshipProperties: { roles: [], roleCodes: ["developer"] },
								},
							],
						},
						{
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "visual-novel-to-genre",
							entities: [
								{ name: "Mystery", externalId: "mystery", providerSlug: "genre.media-catalog" },
								{
									name: "Science Fiction",
									externalId: "science fiction",
									providerSlug: "genre.media-catalog",
								},
							],
						},
					]);
					expect(result.properties).toEqual({
						publishYear: 2002,
						lengthMinutes: 3000,
						providerRating: 85.5,
						publishDate: "2002-08-29",
						productionStatus: "Finished",
						sourceUrl: "https://vndb.org/v17",
						description: "A time-loop mystery.",
					});
					expect(result.assets).toMatchObject([
						{ type: "remote", purpose: "cover", url: "https://i/cover.jpg" },
						{ type: "remote", purpose: "screenshot", url: "https://i/shot1.jpg" },
						{ type: "remote", purpose: "screenshot", url: "https://i/shot2.jpg" },
					]);
					return undefined;
				}),
			),
		);
	});
	it("rejects an externalId that is not a VNDB VN id", () => {
		const host = makeHost(() => httpSuccess({ results: [] }));
		return Effect.runPromise(
			runSandboxTestScript(details, { externalId: "p1" }, host, execution).pipe(
				Effect.flip,
				Effect.map((error) =>
					expect(mediaFailureMessage(error)).toContain("externalId must be a VNDB VN ID"),
				),
			),
		);
	});
});
