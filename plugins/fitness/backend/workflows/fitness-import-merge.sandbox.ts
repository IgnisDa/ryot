import {
	genericImportCaptureReference,
	mergeSortedImportRunPages,
	sortedRunMergeOutputSchema,
} from "@ryot-app/plugin-backend-sdk/imports";
import { defineWorkflow, Effect, selectExecutable } from "@ryot-app/plugin-backend-sdk/workflow";

import { fitnessParsers } from "../imports/references";
import { FitnessMergeInput } from "../imports/schemas";

export default defineWorkflow({
	input: FitnessMergeInput,
	slug: "workflow.import-merge",
	output: sortedRunMergeOutputSchema,
	name: "Merge Fitness import captures",
	checkpoint: sortedRunMergeOutputSchema,
	run: (initial, step, checkpoint) =>
		Effect.gen(function* () {
			const parser = selectExecutable(fitnessParsers, initial.parser);
			const attribution = { runId: initial.runId, command: initial.command };
			const result = yield* mergeSortedImportRunPages(
				{ ...initial, ...checkpoint },
				{
					merge: (name, request) => step.activity(name, parser, { ...request, action: "merge" }),
					capture: (name, operation) =>
						step.child(name, genericImportCaptureReference, { ...attribution, operation }),
				},
			);
			return result.done ? { output: result } : yield* step.save(result);
		}),
});
