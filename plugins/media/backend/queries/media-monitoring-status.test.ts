import { describe, expect } from "bun:test";

import { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/language";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { objectContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { execution } from "../../tests/backend/automations/automation-test-utils";
import { monitoringRows, monitoringTarget } from "../../tests/backend/media-monitoring-rows";
import { ryotqlDocumentNodes } from "../../tests/ryotql-test-utils";
import statusDefinition from "./media-monitoring-status.sandbox";

describe("media monitoring status query", () => {
	it.live(
		"pushes monitorability and status into one query and keeps duplicate results aligned",
		() =>
			Effect.gen(function* () {
				const documents: unknown[] = [];
				const host = defineSandboxTestHost(statusDefinition.manifest, {
					executeRyotql: (document) =>
						Effect.sync(() => {
							documents.push(bindTestRequest(document));
							return monitoringRows([monitoringTarget("entity-a", "library-1")]);
						}),
				});

				expect(
					yield* runSandboxTestScript(
						statusDefinition,
						{ entityIds: ["entity-a", "missing", "entity-a"] },
						host,
						execution,
					),
				).toEqual({
					items: [
						{ status: "found", entityId: "entity-a", isMediaMonitored: true },
						{ status: "notFound", entityId: "missing" },
						{ status: "found", entityId: "entity-a", isMediaMonitored: true },
					],
				});
				expect(documents).toHaveLength(1);
				expect(Schema.is(RyotQLDocument)(documents[0])).toBe(true);
				expect(documents[0]).toEqual<unknown>(
					objectContaining({
						queries: objectContaining({
							targets: objectContaining({
								where: objectContaining({ type: "and" }),
								from: objectContaining({ table: "entity", alias: "entity" }),
								output: objectContaining({
									type: "rows",
									pagination: objectContaining({ limit: 100 }),
									include: [
										objectContaining({
											key: "monitoringLibraries",
											from: { table: "relationship", alias: "monitoringRelationship" },
										}),
									],
								}),
							}),
						}),
					}),
				);
				const nodes = ryotqlDocumentNodes(documents[0]);
				expect(nodes).toContainEqual(
					objectContaining({
						type: "column",
						field: "targetEntityId",
						tableAlias: "monitoringRelationship",
					}),
				);
				expect(nodes).toContainEqual(
					objectContaining({
						operator: "neq",
						type: "comparison",
						right: { type: "literal", value: "global" },
						left: { type: "column", field: "ownership", tableAlias: "monitoringRelationship" },
					}),
				);
				for (const field of ["providerId", "externalId"]) {
					expect(nodes).toContainEqual(
						objectContaining({ field, type: "column", tableAlias: "entity" }),
					);
				}
				expect(nodes).not.toContainEqual(
					objectContaining({ table: "entity", alias: "mediaLibrary" }),
				);
				expect(nodes).not.toContain("show-season");
			}),
		testTimeout,
	);
});
