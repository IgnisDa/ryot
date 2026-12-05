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
	sortedImportRuns(state.runs, (merge) =>
		Effect.gen(function* () {
			const result = yield* step.child(`merge:${merge.prefix}`, merger, {
				...attribution,
				...merge,
				ordinal: state.ordinal,
			});
			state.ordinal = result.ordinal;
			return { pages: result.page, prefix: merge.prefix };
		}),
	);
