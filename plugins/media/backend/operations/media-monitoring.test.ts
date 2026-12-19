import { describe, expect } from "bun:test";

import { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/language";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import {
	MediaMonitoringEnableInput,
	MediaMonitoringOutput,
} from "../../shared/media-monitoring-operations";
import { execution } from "../../tests/backend/automations/automation-test-utils";
import { monitoringRows, monitoringTarget } from "../../tests/backend/media-monitoring-rows";
import disableDefinition from "./media-monitoring-disable.sandbox";
import enableDefinition from "./media-monitoring-enable.sandbox";

const disableManifest = disableDefinition.manifest;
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

	it.live(
		"disables only existing monitoring edges and leaves ordinary media library membership alone",
		() =>
			Effect.gen(function* () {
				const host = defineSandboxTestHost(disableManifest, {
					executeRyotql: () =>
						Effect.succeed(
							monitoringRows([
								monitoringTarget("entity-a", "library-1"),
								monitoringTarget("entity-b"),
							]),
						),
				});

				expect(
					yield* runSandboxTestScript(
						disableDefinition,
						{ entityIds: ["entity-a", "entity-b", "missing"] },
						host,
						execution,
					),
				).toEqual<unknown>({
					output: {
						results: [
							{ status: "found", entityId: "entity-a", isMediaMonitored: false },
							{ status: "found", entityId: "entity-b", isMediaMonitored: false },
							{ status: "notFound", entityId: "missing" },
						],
					},
					changes: {
						relationships: {
							deletes: [
								{
									relationshipSchemaSlug: "media-monitoring",
									source: { kind: "existing", entityId: "entity-a" },
									target: { kind: "existing", entityId: "library-1" },
								},
							],
						},
					},
				});
			}),
		testTimeout,
	);

	it.effect(
		"bounds operation batches and validates aligned result variants",
		() =>
			Effect.gen(function* () {
				yield* Effect.flip(Schema.decodeEffect(MediaMonitoringEnableInput)({ entityIds: [] }));
				yield* Effect.flip(
					Schema.decodeEffect(MediaMonitoringEnableInput)({
						entityIds: Array.from({ length: 51 }, (_, index) => `entity-${index}`),
					}),
				);
				expect(
					yield* Schema.decodeEffect(MediaMonitoringOutput)({
						results: [
							{ status: "found", entityId: "entity-a", isMediaMonitored: true },
							{ status: "notFound", entityId: "missing" },
						],
					}),
				).toEqual({
					results: [
						{ status: "found", entityId: "entity-a", isMediaMonitored: true },
						{ status: "notFound", entityId: "missing" },
					],
				});
			}),
		testTimeout,
	);
});
