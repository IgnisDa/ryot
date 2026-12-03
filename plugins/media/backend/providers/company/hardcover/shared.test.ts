import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-app/plugin-backend-sdk/testing";

import provider from "./provider.sandbox";

type HardcoverCompanyHost = Pick<ScriptHost, "httpCall" | "getPluginConfig">;

const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });

const makeHost = (httpCall: HardcoverCompanyHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, {
		httpCall,
		getPluginConfig: ({ required: keys = [] }) =>
			Effect.succeed(Object.fromEntries(keys.map((key) => [key, "hardcover-key"]))),
	});

const execution = { metadata: {}, sandboxScriptId: "script_test" };

describe("company.hardcover sandbox script", () => {
	it("maps publisher hits and pages by result count", () => {
		const host = makeHost(() =>
			httpSuccess({
				data: {
					publishers: [{ id: 200, name: "Pub House" }, { id: 201, name: "" }, { name: "No Id" }],
				},
			}),
		);

		return runSandboxTestScript(
			providerTestOperation("search", provider.operations.search),
			{ page: 2, query: "pub", pageSize: 20 },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.items).toEqual([{ externalId: "200", title: "Pub House" }]);
				expect(result.details).toEqual({ totalItems: 21, nextPage: null });
				return undefined;
			}),
			Effect.runPromise,
		);
	});

	it("surfaces GraphQL errors from the details response", () => {
		const host = makeHost(() => httpSuccess({ errors: [{ message: "boom" }] }));

		return expect(
			Effect.runPromise(
				runSandboxTestScript(
					providerTestOperation("details", provider.operations.details),
					{ externalId: "200" },
					host,
					execution,
				),
			),
		).rejects.toThrow("Hardcover publisher details GraphQL error: boom");
	});

	it("emits published books as outgoing relationships", () => {
		const host = makeHost(() =>
			httpSuccess({
				data: {
					publishers_by_pk: {
						id: "200",
						name: "Pub House",
						url: "https://pub.example",
						editions: [{ book: { id: 42, title: "The Book" } }, { book: { title: "No Id" } }],
					},
				},
			}),
		);

		return runSandboxTestScript(
			providerTestOperation("details", provider.operations.details),
			{ externalId: "200" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.name).toBe("Pub House");
				expect(result.properties).toEqual({
					images: [],
					alternateNames: [],
					website: "https://pub.example",
				});
				expect(result.relatedEntityGroups).toEqual([
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "company-to-book",
						entities: [
							{
								name: "The Book",
								externalId: "42",
								providerSlug: "book.hardcover",
								relationshipProperties: { roles: [], roleCodes: ["publisher"] },
							},
						],
					},
				]);
				return undefined;
			}),
			Effect.runPromise,
		);
	});
});
