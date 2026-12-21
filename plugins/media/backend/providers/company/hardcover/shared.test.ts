import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	defineSandboxTestHost,
	graphqlTestResponse,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { hardcoverQueries } from "../../../lib/vendors/hardcover";
import { hardcoverTestConfig } from "../../../lib/vendors/hardcover.test-support";
import provider from "./provider.sandbox";

const makeHost = (httpCall: ScriptHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, { httpCall, getPluginConfig: hardcoverTestConfig });
const execution = { metadata: {}, sandboxScriptId: "script_test" };

describe("company.hardcover sandbox script", () => {
	it("emits each published book once, however many editions it has", () => {
		const host = makeHost(() =>
			graphqlTestResponse(hardcoverQueries.publisherDetails, {
				publishers_by_pk: {
					name: "Pub House",
					slug: "pub-house",
					editions: [
						{ book: { id: 42, title: "The Book" } },
						{ book: { id: 42, title: "The Book" } },
						{ book: { id: 43, title: null } },
					],
				},
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "200" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("Pub House");
					expect(result.properties).toEqual({
						alternateNames: [],
						sourceUrl: "https://hardcover.app/publishers/pub-house",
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
								{
									externalId: "43",
									name: "Loading...",
									providerSlug: "book.hardcover",
									relationshipProperties: { roles: [], roleCodes: ["publisher"] },
								},
							],
						},
					]);
				}),
			),
		);
	});
});
