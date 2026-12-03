import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-app/plugin-backend-sdk/testing";

import provider from "./provider.sandbox";

type TvdbHost = Pick<
	ScriptHost,
	"httpCall" | "getCachedValue" | "setCachedValue" | "getPluginConfig"
>;

const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });

const makeHost = (httpCall: TvdbHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, {
		httpCall,
		setCachedValue: () => Effect.succeed(null),
		getCachedValue: () => Effect.succeed("Bearer test-token"),
		getPluginConfig: ({ required: keys = [] }) =>
			Effect.succeed(Object.fromEntries(keys.map((key) => [key, "test-api-key"]))),
	});

const execution = { metadata: {}, sandboxScriptId: "script_test" };

describe("company.tvdb sandbox script", () => {
	it("maps movies and series into outgoing authoritative groups", () => {
		const host = makeHost(() =>
			httpSuccess({
				data: {
					name: "Studio",
					series: [{ id: "3", name: "Show" }],
					movies: [{ id: 2, name: "Film" }, { tvdb_id: "4", title: "Sequel" }, { id: 6 }],
				},
			}),
		);

		return runSandboxTestScript(
			providerTestOperation("details", provider.operations.details),
			{ externalId: "1" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.relatedEntityGroups).toEqual([
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "company-to-movie",
						entities: [
							{
								name: "Film",
								externalId: "2",
								providerSlug: "movie.tvdb",
								relationshipProperties: { roles: [] },
							},
							{
								name: "Sequel",
								externalId: "4",
								providerSlug: "movie.tvdb",
								relationshipProperties: { roles: [] },
							},
							{
								externalId: "6",
								name: "Loading...",
								providerSlug: "movie.tvdb",
								relationshipProperties: { roles: [] },
							},
						],
					},
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "company-to-show",
						entities: [
							{
								name: "Show",
								externalId: "3",
								providerSlug: "show.tvdb",
								relationshipProperties: { roles: [] },
							},
						],
					},
				]);
				return undefined;
			}),
			Effect.runPromise,
		);
	});

	it("collects aliases from strings and name records, image and headquarters", () => {
		const host = makeHost(() =>
			httpSuccess({
				data: {
					name: "Studio",
					country: "United States",
					primaryImage: "https://img.example/logo.png",
					aliases: ["First", { name: "Second" }, { name: "   " }, { code: "x" }],
				},
			}),
		);

		return runSandboxTestScript(
			providerTestOperation("details", provider.operations.details),
			{ externalId: "1" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.name).toBe("Studio");
				expect(result.properties).toEqual({
					headquarters: "United States",
					alternateNames: ["First", "Second"],
					images: [{ type: "remote", purpose: "logo", url: "https://img.example/logo.png" }],
				});
				return undefined;
			}),
			Effect.runPromise,
		);
	});

	it("throws when the company payload has no data", () => {
		const host = makeHost(() => httpSuccess({ data: null }));
		return expect(
			Effect.runPromise(
				runSandboxTestScript(
					providerTestOperation("details", provider.operations.details),
					{ externalId: "1" },
					host,
					execution,
				),
			),
		).rejects.toThrow("TVDB returned no data for this company");
	});

	it("throws when the company has no name", () => {
		const host = makeHost(() => httpSuccess({ data: { movies: [] } }));
		return expect(
			Effect.runPromise(
				runSandboxTestScript(
					providerTestOperation("details", provider.operations.details),
					{ externalId: "1" },
					host,
					execution,
				),
			),
		).rejects.toThrow("TVDB returned no name for this company");
	});

	it("throws for a non-numeric external id", () => {
		const host = makeHost(() => httpSuccess({ data: {} }));
		return expect(
			Effect.runPromise(
				runSandboxTestScript(
					providerTestOperation("details", provider.operations.details),
					{ externalId: "abc" },
					host,
					execution,
				),
			),
		).rejects.toThrow("externalId must be a numeric TVDB company ID");
	});

	it("searches companies and falls back to primaryImage for the image", () => {
		const host = makeHost(() =>
			httpSuccess({
				links: { next: null, total_items: 1 },
				data: [{ tvdb_id: "10", name: "Studio", primaryImage: "https://img.example/p.png" }],
			}),
		);

		return runSandboxTestScript(
			providerTestOperation("search", provider.operations.search),
			{ page: 1, pageSize: 20, query: "studio" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.items).toEqual([
					{ title: "Studio", externalId: "10", imageUrl: "https://img.example/p.png" },
				]);
				return undefined;
			}),
			Effect.runPromise,
		);
	});
});
