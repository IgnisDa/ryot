import { describe, expect } from "bun:test";

import { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/language";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { objectContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { execution } from "../../tests/backend/automations/automation-test-utils";
import { ryotqlDocumentNodes } from "../../tests/ryotql-test-utils";
import definition from "./media-refresh-targets.sandbox";

const { manifest } = definition;

describe("media refresh targets", () => {
	it.live(
		"extracts provider ids from global monitorable roots and preserves cursor pagination",
		() =>
			Effect.gen(function* () {
				const documents: unknown[] = [];
				const host = defineSandboxTestHost(manifest, {
					executeRyotql: (document) =>
						Effect.sync(() => {
							documents.push(bindTestRequest(document));
							return {
								data: {
									targets: {
										type: "rows",
										pageInfo: { limit: 100, hasMore: true, nextCursor: "next-targets" },
										items: [
											{
												entityId: "entity-a",
												externalId: "external-a",
												providerId: "provider-a",
												entitySchemaSlug: "movie",
											},
										],
									},
								},
							};
						}),
				});

				expect(
					yield* runSandboxTestScript(
						definition,
						{ limit: 100, targets: "monitored", after: "targets-cursor" },
						host,
						execution,
					),
				).toEqual({
					output: {
						nextCursor: "next-targets",
						items: [
							{
								entityId: "entity-a",
								externalId: "external-a",
								providerId: "provider-a",
								entitySchemaSlug: "movie",
							},
						],
					},
				});
				expect(Schema.is(RyotQLDocument)(documents[0])).toBe(true);
				expect(documents[0]).toMatchObject({
					queries: {
						targets: {
							where: { type: "and" },
							from: { table: "entity", alias: "entity" },
							output: {
								type: "rows",
								pagination: { limit: 100, after: "targets-cursor" },
								orderBy: [
									{ direction: "asc", expr: { field: "id", type: "column", tableAlias: "entity" } },
								],
							},
						},
					},
				});
				const nodes = ryotqlDocumentNodes(documents[0]);
				for (const field of ["relationshipSchemaSlug", "ownership", "providerId", "externalId"]) {
					expect(nodes).toContain(field);
				}
				expect(nodes).not.toContainEqual(
					objectContaining({ table: "entity", alias: "mediaLibrary" }),
				);
				expect(nodes).not.toContain("show-season");
			}),
		testTimeout,
	);

	it.live(
		"lists finished provider-backed titles whose details were never fetched in full",
		() =>
			Effect.gen(function* () {
				const documents: unknown[] = [];
				const host = defineSandboxTestHost(manifest, {
					executeRyotql: (document) =>
						Effect.sync(() => {
							documents.push(bindTestRequest(document));
							return {
								data: {
									targets: {
										items: [],
										type: "rows",
										pageInfo: { limit: 100, hasMore: false, nextCursor: null },
									},
								},
							};
						}),
				});
				expect(
					yield* runSandboxTestScript(
						definition,
						{ limit: 100, targets: "finished" },
						host,
						execution,
					),
				).toEqual({ output: { items: [], nextCursor: null } });
				const nodes = ryotqlDocumentNodes(documents[0]);
				for (const node of ["relatedPopulatedAt", "complete", "providerId", "externalId"]) {
					expect(nodes).toContain(node);
				}
				expect(nodes).not.toContain("relationshipSchemaSlug");
				expect(nodes).not.toContain("person");
			}),
		testTimeout,
	);
});
