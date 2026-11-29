import {
	type ImportSortedRun,
	sortedImportRuns,
	sortedRunMergeOutputSchema,
} from "@ryot-app/plugin-backend-sdk/imports";
import {
	defineWorkflowReference,
	Effect,
	type WorkflowStep,
	type WorkflowStepFailure,
} from "@ryot-app/plugin-backend-sdk/workflow";

import { MediaMergeInput } from "./process";

const merger = defineWorkflowReference({
	input: MediaMergeInput,
	output: sortedRunMergeOutputSchema,
	workflowSlug: "media-import-merge",
});
export const mediaSortedRuns = (
	step: WorkflowStep,
	attribution: Pick<typeof MediaMergeInput.Type, "runId" | "command">,
	state: { ordinal: number; runs: Array<null | ImportSortedRun> },
): ReturnType<typeof sortedImportRuns<WorkflowStepFailure, never>> =>
	sortedImportRuns(state.runs, (left, right, prefix) =>
		Effect.gen(function* () {
			const result = yield* step.child(`merge:${prefix}`, merger, {
				...attribution,
				left,
				right,
				prefix,
				page: 0,
				leftPage: 0,
				rightPage: 0,
				leftOffset: 0,
				rightOffset: 0,
				ordinal: state.ordinal,
			});
			state.ordinal = result.ordinal;
			return { prefix, pages: result.page };
		}),
	);
