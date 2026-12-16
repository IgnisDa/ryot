import {
	defineOperationReference,
	defineWorkflow,
	defineWorkflowReference,
	Effect,
} from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";

import {
	MediaMonitoringSweepWorkflowInput,
	MediaMonitoringSweepWorkflowOutput,
	MediaMonitoringTargetsActivityInput,
	MediaMonitoringTargetsActivityOutput,
} from "../contracts/workflows";

const BATCH_SIZE = 100;

const listTargets = defineOperationReference({
	operationSlug: "media-monitoring-targets",
	input: MediaMonitoringTargetsActivityInput,
	output: MediaMonitoringTargetsActivityOutput,
});

const providerEntityPopulation = defineWorkflowReference({
	workflowSlug: "kernel:provider-entity-population",
	output: Schema.Struct({ failedCount: Schema.Int }),
	input: Schema.Struct({
		mode: Schema.Literal("refresh"),
		reportFailures: Schema.Literal(true),
		items: Schema.Array(
			Schema.Struct({
				externalId: Schema.String,
				providerId: Schema.String,
				entitySchemaSlug: Schema.String,
			}),
		),
	}),
});

export default defineWorkflow({
	name: "Media monitoring sweep",
	slug: "media-monitoring-sweep",
	input: MediaMonitoringSweepWorkflowInput,
	output: MediaMonitoringSweepWorkflowOutput,
	checkpoint: Schema.Struct({
		after: Schema.String,
		pageIndex: Schema.Int,
		batchIndex: Schema.Int,
		targetCount: Schema.Int,
		failedCount: Schema.Int,
	}),
	run: (_input, step, checkpoint) =>
		Effect.gen(function* () {
			const after = checkpoint?.after;
			let pageIndex = checkpoint?.pageIndex ?? 0;
			let batchIndex = checkpoint?.batchIndex ?? 0;
			let targetCount = checkpoint?.targetCount ?? 0;
			let failedCount = checkpoint?.failedCount ?? 0;
			const result = yield* step.activity(`targets-${pageIndex}`, listTargets, {
				limit: BATCH_SIZE,
				...(after === undefined ? {} : { after }),
			});
			targetCount += result.items.length;
			for (let start = 0; start < result.items.length; start += BATCH_SIZE) {
				const batch = result.items.slice(start, start + BATCH_SIZE);
				const refreshed = yield* step.child(`refresh-${batchIndex}`, providerEntityPopulation, {
					mode: "refresh",
					reportFailures: true,
					items: batch.map(({ externalId, providerId, entitySchemaSlug }) => ({
						externalId,
						providerId,
						entitySchemaSlug,
					})),
				});
				failedCount += refreshed.failedCount;
				batchIndex += 1;
			}
			pageIndex += 1;
			if (result.nextCursor === null || result.nextCursor === "") {
				return { output: { failedCount, targetCount, batchCount: batchIndex } };
			}
			return yield* step.save({
				pageIndex,
				batchIndex,
				failedCount,
				targetCount,
				after: result.nextCursor,
			});
		}),
});
