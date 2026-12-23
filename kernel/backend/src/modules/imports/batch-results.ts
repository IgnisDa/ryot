import {
	INGESTION_CAPTURE_MAX_BYTES,
	type IngestionAttribution,
	type IngestionBatch,
	type IngestionIssue,
	type IngestionOutcome,
	type IngestionReason,
	type IngestionScope,
} from "@ryot-io/contract/modules/imports/ingestion";
import type {
	genericImportApplyResultSchema,
	GenericImportFailure,
} from "@ryot-io/plugin-backend-sdk/imports";
import {
	genericImportChunkSchema,
	genericImportItemIntents,
} from "@ryot-io/plugin-backend-sdk/imports";
import { Effect, Schema } from "effect";

import { definitionText } from "#modules/definitions/text";
import { makeIdempotencyKeys } from "#modules/mutations/idempotency";
import { DatabaseSession } from "#platform/db/session";

import { IngestionCaptures } from "./capture-service";
import {
	genericImportOperationIdentity,
	ingestionItemIdentity,
	summarizeIngestionOutcomes,
} from "./outcomes";
import { ImportsRepository } from "./repository";

export type IngestionOperation = Pick<IngestionOutcome, "unit" | "recordKind" | "operationId"> & {
	readonly itemIdentity: string;
	readonly attribution: IngestionAttribution;
};

export const operationIssue = (
	operation: IngestionOperation,
	severity: IngestionIssue["severity"],
	reason: IngestionReason,
): IngestionIssue => ({
	reason,
	severity,
	id: operation.operationId,
	recordKind: operation.recordKind,
	operationId: operation.operationId,
	attribution: operation.attribution,
});

const reconcileIngestionBatch = Effect.fn("imports.reconcileIngestionBatch")(function* (
	scope: IngestionScope,
	batch: IngestionBatch,
	operations: ReadonlyArray<IngestionOperation>,
) {
	const keys = yield* makeIdempotencyKeys;
	const repository = yield* ImportsRepository;
	const database = yield* DatabaseSession;
	const committed = yield* keys.importItems({
		runId: scope.runId,
		userId: scope.userId,
		itemIdentities: operations.map((operation) => operation.itemIdentity),
	});
	const outcomes: Array<Pick<IngestionOutcome, "unit" | "result" | "recordKind">> = [];
	const results = new Map(committed.map((item) => [item.itemIdentity, item.result]));
	const recordedOutcomes = yield* repository.getOutcomes(
		scope,
		operations.map((operation) => operation.operationId),
	);
	for (const operation of operations) {
		const recorded = recordedOutcomes.get(operation.operationId);
		const result = results.get(operation.itemIdentity);
		if (result !== undefined) {
			outcomes.push({ ...operation, result });
		} else if (recorded) {
			outcomes.push(recorded);
		}
	}
	const summary = summarizeIngestionOutcomes(outcomes);
	yield* database.transaction(
		repository.projectBatch(scope, { ...batch, summary, state: "applied" }),
	);
	return summary;
});

export const genericIngestionOperations = (
	chunk: typeof genericImportChunkSchema.Type,
	runId: IngestionScope["runId"],
	pluginId: null | string,
): IngestionOperation[] => [
	...chunk.items.flatMap((item) =>
		genericImportItemIntents(item).flatMap((intent) =>
			intent.outcome
				? [
						{
							operationId: intent.operationId,
							recordKind: intent.outcome.recordKind,
							unit: definitionText(pluginId, intent.outcome.unit),
							itemIdentity: genericImportOperationIdentity(runId, item, intent.operationId),
							attribution: intent.attribution ?? {
								recordId: item.recordId,
								sourceLabel: item.sourceLabel,
								sourceIdentifier: item.sourceIdentifier,
							},
						},
					]
				: [],
		),
	),
	...chunk.failures.map((failure) => genericIngestionFailureOperation(failure, runId, pluginId)),
];

export const genericIngestionFailureOperation = (
	failure: GenericImportFailure,
	runId: IngestionScope["runId"],
	pluginId: null | string,
): IngestionOperation => ({
	recordKind: failure.recordKind,
	operationId: failure.operationId,
	unit: definitionText(pluginId, failure.unit),
	itemIdentity: ingestionItemIdentity(runId, failure.operationId),
	attribution: {
		sourceLabel: failure.sourceLabel,
		sourceIdentifier: failure.sourceIdentifier,
		recordId: failure.recordId ?? String(failure.itemIndex),
	},
});

export const reconcileGenericIngestionBatch = Effect.fn("imports.reconcileGenericIngestionBatch")(
	function* (scope: IngestionScope, batch: IngestionBatch) {
		const captures = yield* IngestionCaptures;
		const run = yield* (yield* ImportsRepository).getIngestionRunControl(scope);
		const chunk = yield* Schema.decodeEffect(Schema.fromJsonString(genericImportChunkSchema))(
			new TextDecoder().decode(
				yield* captures.read(scope, batch.captureId, INGESTION_CAPTURE_MAX_BYTES),
			),
		);
		const operations = genericIngestionOperations(chunk, scope.runId, run?.pluginId ?? null);
		return yield* reconcileIngestionBatch(scope, batch, operations);
	},
);

/**
 * What applying the batch did: its summary, issues and, for a source that confirms what it delivered
 * (a plugin's), the applied results of its attributed events.
 */
export const genericIngestionBatchResult = Effect.fn("imports.genericIngestionBatchResult")(
	function* (
		scope: IngestionScope,
		batch: IngestionBatch,
		chunk: typeof genericImportChunkSchema.Type,
		pluginId: null | string,
	) {
		const repository = yield* ImportsRepository;
		const keys = yield* makeIdempotencyKeys;
		const operations = genericIngestionOperations(chunk, scope.runId, pluginId).filter(
			(operation) =>
				pluginId !== null &&
				chunk.items.some((item) =>
					item.events.some(
						(intent) =>
							intent.operationId === operation.operationId && intent.attribution !== undefined,
					),
				),
		);
		const committed = yield* keys.importItems({
			runId: scope.runId,
			userId: scope.userId,
			itemIdentities: operations.map((operation) => operation.itemIdentity),
		});
		const confirmed: Array<(typeof genericImportApplyResultSchema.Type)["confirmed"][number]> = [];
		const items = new Map(committed.map((item) => [item.itemIdentity, item]));
		const recordedOutcomes = yield* repository.getOutcomes(
			scope,
			operations.map((operation) => operation.operationId),
		);
		for (const operation of operations) {
			const recorded = recordedOutcomes.get(operation.operationId);
			const item = items.get(operation.itemIdentity);
			const result = item ? item.result : recorded?.result;
			if (
				result === "created" ||
				result === "updated" ||
				result === "unchanged" ||
				result === "skipped"
			) {
				confirmed.push({
					result,
					operationId: operation.operationId,
					attribution: operation.attribution,
					reason: item ? null : (recorded?.reason ?? null),
				});
			}
		}
		return {
			confirmed,
			summary: batch.summary,
			issues: (yield* repository.getBatchIssues(scope, batch.id)).map(({ data }) => data),
		};
	},
);
