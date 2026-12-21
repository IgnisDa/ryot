import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";

import provider from "./provider.sandbox";

type AudiblePersonHost = Pick<ScriptHost, "httpCall">;

const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });

const makeHost = (httpCall: AudiblePersonHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, { httpCall });

const execution = { metadata: {}, sandboxScriptId: "script_test" };

describe("person.audible sandbox script", () => {
	it("paginates the author list and drops entries without an asin or name", () => {
		const host = makeHost(() =>
			httpSuccess([
				{ asin: "a1", name: "First Author" },
				{ name: "", asin: "a2" },
				{ name: "No Asin" },
				{ asin: "a3", name: "Third Author" },
			]),
		);

		return runSandboxTestScript(
			providerTestOperation("search", provider.operations.search),
			{ page: 1, pageSize: 2, query: "author" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.items).toEqual([{ externalId: "a1", title: "First Author" }]);
				expect(result.details).toEqual({ nextPage: 2, totalItems: 4 });
				return undefined;
			}),
			Effect.runPromise,
		);
	});
});
