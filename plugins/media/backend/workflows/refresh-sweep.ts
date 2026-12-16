import {
	defineOperationReference,
	defineWorkflowReference,
	Effect,
	type WorkflowStep,
} from "@ryot-io/plugin-backend-sdk/workflow";
import { type Effect as KitEffect, Schema } from "@ryot-io/plugin-kit/effect";

import {
	type MediaRefreshSweepInput,
	type MediaRefreshTargets,
	MediaRefreshTargetsInput,
	MediaRefreshTargetsOutput,
} from "../contracts/workflows";

const BATCH_SIZE = 100;

const listTargets = defineOperationReference({
	input: MediaRefreshTargetsInput,
	output: MediaRefreshTargetsOutput,
	operationSlug: "media-refresh-targets",
});

const providerEntityPopulation = defineWorkflowReference({
	output: Schema.Array(Schema.Unknown),
	workflowSlug: "kernel:provider-entity-population",
	input: Schema.Struct({
		mode: Schema.Literals(["ensure", "refresh"]),
		items: Schema.Array(
			Schema.Struct({
				externalId: Schema.String,
				providerId: Schema.String,
				entitySchemaSlug: Schema.String,
			}),
		),
	}),
});

export const refreshSweepCheckpoint = Schema.Struct({
	after: Schema.String,
	pageIndex: Schema.Int,
	batchIndex: Schema.Int,
	targetCount: Schema.Int,
});

/** Fully populates every target page by page, `refresh` again or `ensure` once. */
export const refreshSweep =
	(sweep: {
		readonly mode: "ensure" | "refresh";
		readonly targets: typeof MediaRefreshTargets.Type;
	}) =>
	(
		_input: typeof MediaRefreshSweepInput.Type,
		step: WorkflowStep & {
			readonly save: (
				checkpoint: typeof refreshSweepCheckpoint.Type,
			) => KitEffect.Effect<never, unknown>;
		},
		checkpoint: null | typeof refreshSweepCheckpoint.Type,
	) =>
		Effect.gen(function* () {
			const after = checkpoint?.after;
			let pageIndex = checkpoint?.pageIndex ?? 0;
			let batchIndex = checkpoint?.batchIndex ?? 0;
			let targetCount = checkpoint?.targetCount ?? 0;
			const result = yield* step.activity(`targets-${pageIndex}`, listTargets, {
				limit: BATCH_SIZE,
				targets: sweep.targets,
				...(after === undefined ? {} : { after }),
			});
			targetCount += result.items.length;
			for (let start = 0; start < result.items.length; start += BATCH_SIZE) {
				const batch = result.items.slice(start, start + BATCH_SIZE);
				yield* step.child(`refresh-${batchIndex}`, providerEntityPopulation, {
					mode: sweep.mode,
					items: batch.map(({ externalId, providerId, entitySchemaSlug }) => ({
						externalId,
						providerId,
						entitySchemaSlug,
					})),
				});
				batchIndex += 1;
			}
			pageIndex += 1;
			if (result.nextCursor === null || result.nextCursor === "") {
				return { output: { targetCount, batchCount: batchIndex } };
			}
			return yield* step.save({ pageIndex, batchIndex, targetCount, after: result.nextCursor });
		});
