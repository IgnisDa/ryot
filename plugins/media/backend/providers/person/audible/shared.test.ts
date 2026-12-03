import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-app/plugin-backend-sdk/testing";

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

	it("maps author details to name, image and source url", () => {
		const host = makeHost(() =>
			httpSuccess({
				name: "Author Name",
				description: "Bio text.",
				image: "https://img/author.jpg",
			}),
		);

		return runSandboxTestScript(
			providerTestOperation("details", provider.operations.details),
			{ externalId: "a1" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.name).toBe("Author Name");
				expect(result.properties).toEqual({
					alternateNames: [],
					description: "Bio text\\.",
					sourceUrl: "https://www.audible.com/author/a1",
					images: [{ type: "remote", purpose: "profile", url: "https://img/author.jpg" }],
				});
				return undefined;
			}),
			Effect.runPromise,
		);
	});

	it("throws when the author payload has no name", () => {
		const host = makeHost(() => httpSuccess({ description: "Bio." }));

		return expect(
			Effect.runPromise(
				runSandboxTestScript(
					providerTestOperation("details", provider.operations.details),
					{ externalId: "a1" },
					host,
					execution,
				),
			),
		).rejects.toThrow("Audnex returned no author name");
	});
});
