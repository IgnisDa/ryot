import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-app/plugin-backend-sdk/testing";
import { Effect } from "@ryot-app/plugin-kit/effect";

import { mediaFailureMessage } from "../../../lib/error-message";
import provider from "./provider.sandbox";

type MetronComicBookHost = Pick<ScriptHost, "httpCall" | "getPluginConfig">;
const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });
const makeHost = (httpCall: MetronComicBookHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, {
		httpCall,
		getPluginConfig: ({ required: keys = [] }) =>
			Effect.succeed(
				Object.fromEntries(keys.map((key) => [key, key === "metronUsername" ? "user" : "pass"])),
			),
	});
const execution = { metadata: {}, sandboxScriptId: "script_test" };
const sagaSeries = {
	id: 10,
	name: "Saga",
	year_began: 2012,
	series_type: { id: 13, name: "Single Issue" },
};
const issueDetail = (overrides: Record<string, unknown> = {}) => ({
	id: 1,
	arcs: [],
	number: "1",
	credits: [],
	series: sagaSeries,
	...overrides,
});
describe("comic-book.metron sandbox script", () => {
	it("loads Basic auth credentials and maps issue search results", () => {
		const configKeys: string[] = [];
		const host = defineSandboxTestHost(provider.manifest, {
			getPluginConfig: ({ required: keys = [] }) => {
				configKeys.push(...keys);
				return Effect.succeed(
					Object.fromEntries(keys.map((key) => [key, key === "metronUsername" ? "user" : "pass"])),
				);
			},
			httpCall: (_method, url, options) => {
				const requestUrl = new URL(url);
				expect(requestUrl.host).toBe("metron.cloud");
				expect(requestUrl.pathname).toBe("/api/issue/");
				expect(options?.headers).toEqual({ Authorization: "Basic dXNlcjpwYXNz" });
				return httpSuccess({
					count: 1,
					results: [
						{
							id: 5,
							number: "1",
							image: "https://img/m.jpg",
							issue: "My Series TPB (2020) #1",
							cover_date: "2021-01-01T00:30:00+01:00",
							series: { id: 3, year_began: 2020, name: "My Series" },
						},
					],
				});
			},
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 1, pageSize: 20, query: "series" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(configKeys).toEqual(["metronUsername", "metronPassword"]);
					expect(result).toMatchObject({
						details: { totalItems: 1, nextPage: null },
						items: [{ externalId: "5", metadata: [2020], title: "My Series TPB (2020) #1" }],
					});
					return undefined;
				}),
			),
		);
	});
	it("keeps arc issues as related entities", () => {
		const host = makeHost((_method, url) => {
			if (url.includes("/issue/1/")) {
				return httpSuccess(issueDetail({ arcs: [{ id: 55 }], cover_date: "2024-01-01" }));
			}
			return httpSuccess({
				results: [
					{ id: 1, number: "1", issue: "Saga (2012) #1" },
					{ id: 2, number: "2", issue: "Saga (2012) #2" },
					{ id: 3, number: "3" },
				],
			});
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.relatedEntityGroups).toEqual([
						{
							entities: [],
							direction: "incoming",
							coverage: { status: "complete" },
							synchronization: "authoritative",
							relationshipSchemaSlug: "person-to-comic-book",
						},
						{
							direction: "incoming",
							synchronization: "additive",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "comic-book-group-to-comic-book",
							entities: [
								{
									externalId: "10",
									name: "Saga (2012)",
									providerSlug: "comic-book-group.metron",
									relationshipProperties: { roles: ["Member"] },
								},
							],
						},
						{
							direction: "outgoing",
							coverage: { status: "complete" },
							synchronization: "authoritative",
							relationshipSchemaSlug: "media-suggestion",
							entities: [
								{ externalId: "2", name: "Saga (2012) #2", providerSlug: "comic-book.metron" },
							],
						},
						{
							entities: [],
							direction: "outgoing",
							coverage: { status: "complete" },
							synchronization: "authoritative",
							relationshipSchemaSlug: "comic-book-to-genre",
						},
					]);
					return undefined;
				}),
			),
		);
	});

	it("maps the issue page count", () => {
		const host = makeHost(() => httpSuccess(issueDetail({ page: 152 })));
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.properties).toMatchObject({ pages: 152 });
					return undefined;
				}),
			),
		);
	});

	it.each([
		[
			"trade paperback",
			{ id: 10, name: "Trade Paperback" },
			"trade-paperback",
			"Ultimate X-Men by Peach Momoko TPB (2024)",
			"Ultimate X-Men by Peach Momoko TPB (2024) #1",
		],
		[
			"digital chapters",
			{ id: 12, name: "Digital Chapters" },
			"digital-chapters",
			"Ultimate X-Men by Peach Momoko (2024) Digital",
			"Ultimate X-Men by Peach Momoko (2024) Digital Chapter #1",
		],
		[
			"unknown",
			{ id: 99, name: "Something New" },
			null,
			"Ultimate X-Men by Peach Momoko (2024)",
			"Ultimate X-Men by Peach Momoko (2024) #1",
		],
	])(
		"names %s issues and their series like Metron",
		(_label, seriesType, format, seriesName, name) => {
			const host = makeHost(() =>
				httpSuccess(
					issueDetail({
						series: {
							id: 10,
							year_began: 2024,
							series_type: seriesType,
							name: "Ultimate X-Men by Peach Momoko",
						},
					}),
				),
			);
			return Effect.runPromise(
				runSandboxTestScript(
					providerTestOperation("details", provider.operations.details),
					{ externalId: "1" },
					host,
					execution,
				).pipe(
					Effect.map((result) => {
						expect(result.name).toBe(name);
						expect(result.properties).toMatchObject({ format });
						expect(
							result.relatedEntityGroups?.find(
								(group) => group.relationshipSchemaSlug === "comic-book-group-to-comic-book",
							)?.entities,
						).toEqual([
							{
								name: seriesName,
								externalId: "10",
								providerSlug: "comic-book-group.metron",
								relationshipProperties: { roles: ["Member"] },
							},
						]);
					}),
				),
			);
		},
	);

	it("fails when the issue has no series", () => {
		const host = makeHost(() => httpSuccess(issueDetail({ series: null })));
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "1" },
				host,
				execution,
			).pipe(
				Effect.flip,
				Effect.map((error) =>
					expect(mediaFailureMessage(error)).toBe("Metron issue is missing its series"),
				),
			),
		);
	});

	it("marks the first three arcs and their first 20 issues as the complete curated set", () => {
		const requestedArcIds: string[] = [];
		const host = makeHost((_method, url) => {
			if (url.includes("/issue/1/")) {
				return httpSuccess(issueDetail({ arcs: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }] }));
			}
			const requestUrl = new URL(url);
			const arcId = requestUrl.pathname.match(/\/arc\/(\d+)\//)?.[1];
			if (arcId) {
				requestedArcIds.push(arcId);
				expect(requestUrl.searchParams.get("page_size")).toBe("20");
				return httpSuccess({
					count: 100,
					next: "https://metron.cloud/api/arc/1/issue_list/?page=2",
					results: Array.from({ length: 20 }, (_, index) => ({
						id: Number(arcId) * 100 + index,
						issue: `Series ${arcId} (2020) #${index + 1}`,
					})),
				});
			}
			return httpSuccess({});
		});

		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					const suggestions = result.relatedEntityGroups?.find(
						(group) => group.relationshipSchemaSlug === "media-suggestion",
					);
					expect(requestedArcIds).toEqual(["1", "2", "3"]);
					expect(suggestions?.coverage).toEqual({ status: "complete" });
					expect(suggestions?.entities).toHaveLength(60);
				}),
			),
		);
	});
	it("merges duplicate credit roles into one person entity", () => {
		const host = makeHost((_method, url) => {
			if (url.includes("/issue/1/")) {
				return httpSuccess(
					issueDetail({
						number: "5",
						credits: [
							{ id: 7, creator: "Jane Doe", role: [{ name: "Writer" }] },
							{ id: 7, creator: "Jane Doe", role: [{ name: "Artist" }] },
						],
					}),
				);
			}
			return httpSuccess({ results: [] });
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("Saga (2012) #5");
					const people = result.relatedEntityGroups?.find(
						(group: { readonly relationshipSchemaSlug: string }) =>
							group.relationshipSchemaSlug === "person-to-comic-book",
					);
					expect(people?.entities).toEqual([
						{
							externalId: "7",
							name: "Jane Doe",
							providerSlug: "person.metron",
							relationshipProperties: { roles: ["Writer", "Artist"] },
						},
					]);
					return undefined;
				}),
			),
		);
	});
	it("preserves first-seen people and case-sensitive role order across repeated credits", () => {
		const host = makeHost(() =>
			httpSuccess(
				issueDetail({
					credits: [
						{
							id: 8,
							creator: "First Person",
							role: [{ name: "Artist" }, { name: "Artist" }, { name: "Writer" }],
						},
						{ id: 7, creator: "Second Person", role: [{ name: "Editor" }] },
						{
							id: "8",
							creator: "Changed Name",
							role: [{ name: "Artist" }, { name: "writer" }, { name: "Colorist" }],
						},
						{ id: 7, creator: "Second Person", role: [{ name: "Editor" }] },
					],
				}),
			),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(
						result.relatedEntityGroups?.find(
							(group) => group.relationshipSchemaSlug === "person-to-comic-book",
						),
					).toEqual({
						direction: "incoming",
						coverage: { status: "complete" },
						synchronization: "authoritative",
						relationshipSchemaSlug: "person-to-comic-book",
						entities: [
							{
								externalId: "8",
								name: "First Person",
								providerSlug: "person.metron",
								relationshipProperties: { roles: ["Artist", "Writer", "writer", "Colorist"] },
							},
							{
								externalId: "7",
								name: "Second Person",
								providerSlug: "person.metron",
								relationshipProperties: { roles: ["Editor"] },
							},
						],
					});
				}),
			),
		);
	});
	it.each([
		["missing then named", [undefined, "Jane Doe"]],
		["named then missing", ["Jane Doe", undefined]],
	])("keeps the real name for duplicate Writer credits: %s", (_label, names) => {
		const host = makeHost(() =>
			httpSuccess(
				issueDetail({
					credits: names.map((creator) => ({ id: 7, creator, role: [{ name: "Writer" }] })),
				}),
			),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(
						result.relatedEntityGroups?.find(
							(group) => group.relationshipSchemaSlug === "person-to-comic-book",
						)?.entities,
					).toEqual([
						{
							externalId: "7",
							name: "Jane Doe",
							providerSlug: "person.metron",
							relationshipProperties: { roles: ["Writer"] },
						},
					]);
				}),
			),
		);
	});
	it("ignores malformed credits and merges Contributor fallback with parsed roles", () => {
		const host = makeHost(() =>
			httpSuccess(
				issueDetail({
					credits: [
						null,
						"invalid",
						{},
						{ id: null, creator: "No ID" },
						{ id: " ", creator: "Blank ID" },
						{ id: 7, role: [null, {}, { name: " " }, { name: 3 }] },
						{ id: 8, role: "Writer", creator: "Other Person" },
						{ id: 7, role: [], creator: " Jane Doe " },
						{ id: 7, creator: "Jane Doe", role: [{ name: " Writer " }, null] },
						{ id: 8, creator: "Other Person" },
					],
				}),
			),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(
						result.relatedEntityGroups?.find(
							(group) => group.relationshipSchemaSlug === "person-to-comic-book",
						)?.entities,
					).toEqual([
						{
							externalId: "7",
							name: "Jane Doe",
							providerSlug: "person.metron",
							relationshipProperties: { roles: ["Writer"] },
						},
						{
							externalId: "8",
							name: "Other Person",
							providerSlug: "person.metron",
							relationshipProperties: { roles: [] },
						},
					]);
				}),
			),
		);
	});
	it.each([
		["empty", []],
		["missing", undefined],
		["non-array", {}],
		["invalid", [null, {}, { id: "" }]],
	])("clears authoritative people for %s credits", (_label, credits) => {
		const host = makeHost(() => httpSuccess(issueDetail({ credits })));
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(
						result.relatedEntityGroups?.find(
							(group) => group.relationshipSchemaSlug === "person-to-comic-book",
						),
					).toEqual({
						entities: [],
						direction: "incoming",
						coverage: { status: "complete" },
						synchronization: "authoritative",
						relationshipSchemaSlug: "person-to-comic-book",
					});
				}),
			),
		);
	});
});
