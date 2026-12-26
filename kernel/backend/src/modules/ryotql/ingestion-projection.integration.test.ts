import { expect } from "bun:test";

import { importIssuesRecipe, manualImportRunsRecipe } from "@ryot-io/ryotql-recipes/import-runs";
import { queryPaging } from "@ryot-io/ryotql/paging";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer, Result } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { user } from "#schema/tables/auth";
import { importIssue, importItem, importRun } from "#schema/tables/imports";
import { makeAppConfigLayer, makeConfigProviderLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { unavailableComputedQueriesLayer } from "./computed.test-support";
import { RyotQLService } from "./service";

const testLayer = RyotQLService.layer.pipe(
	Layer.provide(unavailableComputedQueriesLayer),
	Layer.provideMerge(isolatedDatabaseLayer("ingestion_projection")),
	Layer.provide(makeConfigProviderLayer()),
);

layer(testLayer.pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect(
		"aggregates committed batches by kind and unit and isolates attributed issue pages",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				yield* session.run((db) =>
					Effect.gen(function* () {
						yield* db
							.insert(user)
							.values({ id: "owner", name: "Owner", email: "owner@example.test" });
						yield* db
							.insert(user)
							.values({ id: "other", name: "Other", email: "other@example.test" });
						yield* db
							.insert(importRun)
							.values({ id: "run", userId: "owner", status: "running", source: "data-json" });
						yield* db
							.insert(importItem)
							.values({
								runId: "run",
								id: "capture",
								kind: "payload",
								published: true,
								data: {
									ordinal: 0,
									state: "sealed",
									checkpoint: null,
									phase: "collection",
									stagingExecutionId: null,
									inputFingerprint: "capture",
									payload: { byteSize: 0, locator: "capture", checksum: "capture" },
								},
							});
						for (const ordinal of [0, 1]) {
							const id = `batch-${ordinal}`;
							yield* db
								.insert(importItem)
								.values({
									id,
									runId: "run",
									kind: "batch",
									operationIds: [],
									data: {
										id,
										ordinal,
										state: "applied",
										captureId: "capture",
										inputFingerprint: id,
										summary: [
											{
												recordKind: "entry",
												unit: { namespace: "plugin", key: "test.logged-entries" },
												counts: {
													created: 6,
													updated: 1,
													skipped: 3,
													unchanged: 2,
													unsuccessful: 4,
												},
											},
										],
									},
								});
						}
						for (const id of ["issue-a", "issue-b"]) {
							yield* db
								.insert(importIssue)
								.values({
									runId: "run",
									data: {
										id,
										operationId: id,
										severity: "error",
										recordKind: "entry",
										reason: { key: "example-service", code: "provider-unavailable" },
										attribution: {
											recordId: id,
											sourceLabel: "Item",
											sourceIdentifier: "source-entry",
										},
									},
								});
						}
					}),
				);
				const service = yield* RyotQLService;
				const recipe = manualImportRunsRecipe;
				const recipeRequest = {
					arguments: {},
					source: { kind: "inline", document: recipe.document } as const,
					pages: Object.fromEntries(
						Object.entries(recipe.document.queries).flatMap(([key, query]) =>
							queryPaging(query) === null ? [] : [[key, { limit: 10 }]],
						),
					),
				};
				const runs = Result.getOrThrow(
					recipe.decode(
						yield* service.executeForUser("owner", null, "kernel", recipeRequest, "internal"),
					),
				);
				const run = runs.items[0];
				assert(run);
				expect(run.summary).toEqual([
					{
						recordKind: "entry",
						unit: { namespace: "plugin", key: "test.logged-entries" },
						counts: { updated: 2, skipped: 6, created: 12, unchanged: 4, unsuccessful: 8 },
					},
				]);
				const issuesRecipe = importIssuesRecipe;
				const issuesRecipeRequest = {
					arguments: { runId: "run" },
					pages: { issues: { limit: 1 } },
					source: { kind: "inline", document: issuesRecipe.document } as const,
				};
				const issues = Result.getOrThrow(
					issuesRecipe.decode(
						yield* service.executeForUser("owner", null, "kernel", issuesRecipeRequest, "internal"),
					),
				);
				expect(issues.items[0]?.data.attribution).toEqual({
					recordId: "issue-a",
					sourceLabel: "Item",
					sourceIdentifier: "source-entry",
				});
				assert(issues.pageInfo.nextCursor);
				const nextRecipeRequest = {
					...issuesRecipeRequest,
					pages: {
						issues: { ...issuesRecipeRequest.pages.issues, after: issues.pageInfo.nextCursor },
					},
				};
				const next = Result.getOrThrow(
					issuesRecipe.decode(
						yield* service.executeForUser("owner", null, "kernel", nextRecipeRequest, "internal"),
					),
				);
				expect(next.items.map(({ id }) => id)).toEqual(["issue-b"]);
				expect(
					Result.getOrThrow(
						issuesRecipe.decode(
							yield* service.executeForUser(
								"other",
								null,
								"kernel",
								issuesRecipeRequest,
								"internal",
							),
						),
					).items,
				).toEqual([]);
				expect(
					Result.getOrThrow(
						recipe.decode(
							yield* service.executeForUser("other", null, "kernel", recipeRequest, "internal"),
						),
					).items,
				).toEqual([]);
			}),
		testTimeout,
	);
});
