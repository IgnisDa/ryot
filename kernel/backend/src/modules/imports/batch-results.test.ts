import { expect } from "bun:test";

import type { IngestionBatch, IngestionOutcome } from "@ryot-io/contract/modules/imports/ingestion";
import type { GenericImportChunk } from "@ryot-io/plugin-backend-sdk/imports";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { genericIngestionBatchResult, reconcileGenericIngestionBatch } from "./batch-results";
import { IngestionCaptures } from "./capture-service";
import {
	ingestionTestDatabase,
	ingestionTestItem,
	ingestionTestNow,
	ingestionTestRun,
	ingestionTestScope,
} from "./ingestion.test-support";
import { genericImportOperationIdentity } from "./outcomes";
import { ImportsRepository } from "./repository";

const batch: IngestionBatch = {
	ordinal: 0,
	id: "batch",
	summary: [],
	state: "applying",
	captureId: "capture",
	inputFingerprint: "fingerprint",
};
const chunk: GenericImportChunk = {
	failures: [],
	items: [
		{
			itemIndex: 0,
			recordId: "group",
			relationships: [],
			sourceLabel: "Group",
			sourceIdentifier: "group",
			subjectEntityAlias: "item",
			entities: [
				{
					name: "Item",
					alias: "item",
					properties: {},
					operationId: "support",
					entitySchemaSlug: "item",
				},
			],
			events: ["committed", "skipped", "failed", "unapplied"].map((operationId) => ({
				operationId,
				properties: {},
				entityAlias: "item",
				eventSchemaSlug: "entry",
				occurredAt: ingestionTestNow,
				outcome: { recordKind: "entry", unit: { key: "test.entries" } },
				attribution: {
					recordId: operationId,
					sourceLabel: "History",
					sourceIdentifier: `item/${operationId}`,
				},
			})),
		},
	],
};
const recorded = (operationId: string, result: "skipped" | "unsuccessful"): IngestionOutcome => ({
	result,
	operationId,
	recordKind: "entry",
	inputFingerprint: "fingerprint",
	reason: { key: null, code: result },
	unit: { key: "test.entries", namespace: "plugin-1" },
	attribution: {
		recordId: operationId,
		sourceLabel: "History",
		sourceIdentifier: `item/${operationId}`,
	},
});

it.effect(
	"reconciles a late committed item before cancellation and returns only attributed event completion facts",
	() =>
		Effect.gen(function* () {
			const [item] = chunk.items;
			assert(item);
			const items = [
				ingestionTestItem(
					genericImportOperationIdentity(ingestionTestScope.runId, item, "committed"),
					"created",
				),
			];
			const outcomes = new Map(
				[
					recorded("committed", "unsuccessful"),
					recorded("skipped", "skipped"),
					recorded("failed", "unsuccessful"),
				].map((outcome) => [outcome.operationId, outcome]),
			);
			const projections: IngestionBatch[] = [];
			const dependencies = Layer.mergeAll(
				ingestionTestDatabase(() => items),
				Layer.mock(IngestionCaptures)({
					read: () => Effect.succeed(Buffer.from(JSON.stringify(chunk))),
				}),
				Layer.mock(ImportsRepository)({
					getBatchIssues: () => Effect.succeed([]),
					getIngestionRunControl: () => Effect.succeed(ingestionTestRun()),
					projectBatch: (_scope, value) =>
						Effect.sync(() => {
							projections.push(value);
							return true;
						}),
					getOutcomes: (_scope, ids) =>
						Effect.succeed(
							new Map(
								ids.flatMap((id) => {
									const outcome = outcomes.get(id);
									return outcome === undefined ? [] : [[id, outcome] as const];
								}),
							),
						),
				}),
			);
			yield* Effect.gen(function* () {
				const summary = yield* reconcileGenericIngestionBatch(ingestionTestScope, batch);
				expect(summary).toEqual([
					{
						recordKind: "entry",
						unit: { key: "test.entries", namespace: "plugin-1" },
						counts: { created: 1, updated: 0, skipped: 1, unchanged: 0, unsuccessful: 1 },
					},
				]);
				expect(projections).toEqual([{ ...batch, summary, state: "applied" }]);
				const result = yield* genericIngestionBatchResult(
					ingestionTestScope,
					{ ...batch, summary },
					chunk,
					"plugin-1",
				);
				expect(result.confirmed).toEqual([
					{
						reason: null,
						result: "created",
						operationId: "committed",
						attribution: {
							recordId: "committed",
							sourceLabel: "History",
							sourceIdentifier: "item/committed",
						},
					},
					{
						result: "skipped",
						operationId: "skipped",
						reason: { key: null, code: "skipped" },
						attribution: {
							recordId: "skipped",
							sourceLabel: "History",
							sourceIdentifier: "item/skipped",
						},
					},
				]);
			}).pipe(Effect.provideContext(yield* Layer.build(dependencies)));
		}),
	testTimeout,
);
