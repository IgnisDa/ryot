import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-app/plugin-backend-sdk/testing";

import provider from "./provider.sandbox";

type VndbHost = Pick<ScriptHost, "httpCall">;

const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });

const makeHost = (httpCall: VndbHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, { httpCall });

const execution = { metadata: {}, sandboxScriptId: "script_test" };

describe("person.vndb sandbox script", () => {
	it("maps producer search hits and drops entries missing an id or name", () => {
		const host = makeHost(() =>
			httpSuccess({
				count: 1,
				more: false,
				results: [{ id: "p1", name: "KID" }, { id: "p2", name: "" }, { name: "No Id" }],
			}),
		);

		return runSandboxTestScript(
			providerTestOperation("search", provider.operations.search),
			{ page: 1, query: "kid", pageSize: 20 },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.items).toEqual([{ title: "KID", externalId: "p1" }]);
				expect(result.details).toEqual({ totalItems: 1, nextPage: null });
				return undefined;
			}),
			Effect.runPromise,
		);
	});

	it("maps producer details with cleaned aliases", () => {
		const host = makeHost(() =>
			httpSuccess({
				results: [
					{
						id: "p1",
						name: "KID",
						description: "A game developer.",
						aliases: ["Kindle Imagine Develop", "", "  "],
					},
				],
			}),
		);

		return runSandboxTestScript(
			providerTestOperation("details", provider.operations.details),
			{ externalId: "p1" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.name).toBe("KID");
				expect(result.relatedEntityGroups).toBeUndefined();
				expect(result.properties).toEqual({
					images: [],
					sourceUrl: "https://vndb.org/p1",
					description: "A game developer.",
					alternateNames: ["Kindle Imagine Develop"],
				});
				return undefined;
			}),
			Effect.runPromise,
		);
	});

	it("rejects an externalId that is not a VNDB producer id", () => {
		const host = makeHost(() => httpSuccess({ results: [] }));
		return Effect.runPromise(
			Effect.gen(function* () {
				const error = yield* runSandboxTestScript(
					providerTestOperation("details", provider.operations.details),
					{ externalId: "v17" },
					host,
					execution,
				).pipe(Effect.orDie, Effect.catchDefect(Effect.succeed));
				expect(error).toBeInstanceOf(Error);
			}),
		);
	});
});
