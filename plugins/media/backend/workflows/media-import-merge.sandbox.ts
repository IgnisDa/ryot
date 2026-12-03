import {
	genericImportCaptureReference,
	mergeSortedImportRunPages,
	sortedRunMergeOutputSchema,
} from "@ryot-app/plugin-backend-sdk/imports";
import { defineWorkflow, Effect } from "@ryot-app/plugin-backend-sdk/workflow";

import { MediaMergeInput } from "../imports/process";
import { mediaMerge } from "../imports/references";

export default defineWorkflow({
	input: MediaMergeInput,
	output: sortedRunMergeOutputSchema,
	slug: "workflow.media-import-merge",
	name: "Merge media source captures",
	checkpoint: sortedRunMergeOutputSchema,
	run: (initial, step, checkpoint) =>
		Effect.gen(function* () {
			const attribution = { runId: initial.runId, command: initial.command };
			const result = yield* mergeSortedImportRunPages(
				{ ...initial, ...checkpoint },
				{
					capture: (name, operation) =>
						step.child(name, genericImportCaptureReference, { ...attribution, operation }),
					merge: (name, request) =>
						step.activity(name, mediaMerge, {
							...request,
							offset: 0,
							header: "",
							fileIndex: 0,
							itemIndex: 0,
							settings: {},
							action: "merge",
							importedAt: initial.command.occurredAt,
						}),
				},
			);
			return result.done ? { output: result } : yield* step.save(result);
		}),
});
