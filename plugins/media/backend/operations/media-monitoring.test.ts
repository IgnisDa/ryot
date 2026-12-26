import { describe, expect } from "bun:test";

import { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/language";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { execution } from "../../tests/backend/automations/automation-test-utils";
import { monitoringRows, monitoringTarget } from "../../tests/backend/media-monitoring-rows";
import enableDefinition from "./media-monitoring-enable.sandbox";

const enableManifest = enableDefinition.manifest;

const libraryRows = (items: unknown[]) => ({
	data: {
		mediaLibrary: { items, type: "rows", pageInfo: { limit: 1, hasMore: false, nextCursor: null } },
	},
});

describe("media monitoring operations", () => {
	it.live(
		"enables valid targets with one relationship change set",
		() =>
			Effect.gen(function* () {
				const documents: unknown[] = [];
				const host = defineSandboxTestHost(enableManifest, {
					executeRyotql: (document) =>
						Effect.gen(function* () {
							documents.push(bindTestRequest(document));
							const query = yield* Schema.decodeEffect(RyotQLDocument)(
								bindTestRequest(document),
							).pipe(Effect.orDie);
							return "mediaLibrary" in query.queries
								? libraryRows([{ entityId: "library-1" }])
								: monitoringRows([monitoringTarget("entity-a")]);
						}),
				});

				expect(
					yield* runSandboxTestScript(
						enableDefinition,
						{ entityIds: ["entity-a", "missing"] },
						host,
						execution,
					),
				).toEqual<unknown>({
					output: {
						results: [
							{ status: "found", entityId: "entity-a", isMediaMonitored: true },
							{ status: "notFound", entityId: "missing" },
						],
					},
					changes: {
						relationships: {
							upserts: ["in-media-library", "media-monitoring"].map((relationshipSchemaSlug) => ({
								properties: {},
								relationshipSchemaSlug,
								propertiesMode: "merge",
								source: { kind: "existing", entityId: "entity-a" },
								target: { kind: "existing", entityId: "library-1" },
							})),
						},
					},
				});
				expect(documents).toHaveLength(2);
				for (const document of documents) {
					expect(Schema.is(RyotQLDocument)(document)).toBe(true);
				}
			}),
		testTimeout,
	);
});
