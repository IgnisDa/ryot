import {
	genericImportCaptureReference,
	mergeSortedImportRunPages,
	sortedRunMergeOutputSchema,
} from "@ryot-app/plugin-backend-sdk/imports";
import { defineManifest, defineWorkflow, Effect } from "@ryot-app/plugin-backend-sdk/workflow";

import { MediaMergeInput } from "../imports/process";
import { mediaMerge } from "../imports/references";

export const manifest = defineManifest({
	kind: "workflow",
	slug: "workflow.media-import-merge",
	name: "Merge media source captures",
});
export default defineWorkflow({
	manifest,
	input: MediaMergeInput,
	output: sortedRunMergeOutputSchema,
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
