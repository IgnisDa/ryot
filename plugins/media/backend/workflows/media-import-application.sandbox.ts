import {
	genericImportActivityReference,
	importActivityOperation,
} from "@ryot-app/plugin-backend-sdk/imports";
import { defineWorkflow, Effect } from "@ryot-app/plugin-backend-sdk/workflow";

import { applyMediaSegment } from "../imports/application-segment";
import { MediaApplicationInput, MediaApplicationOutput } from "../imports/process";
import { appendMediaIssues } from "../imports/reports";

export default defineWorkflow({
	input: MediaApplicationInput,
	output: MediaApplicationOutput,
	checkpoint: MediaApplicationOutput,
	name: "Apply captured media batches",
	slug: "workflow.media-import-application",
	run: (input, step, checkpoint) =>
		Effect.gen(function* () {
			if (input.integrationScriptSlug !== null) {
				throw new Error("Media source application cannot select an integration adapter");
			}
			const issues = [...(checkpoint?.issues ?? [])];
			const result = yield* applyMediaSegment(
				{ ...input, ...checkpoint, issueLimit: input.issueLimit - issues.length },
				step,
			);
			appendMediaIssues(issues, result.issues, input.issueLimit);
			const next = { ...result, issues };
			yield* step.child("progress", genericImportActivityReference, {
				runId: input.runId,
				command: input.command,
				operation: importActivityOperation({
					kind: "writing",
					unit: "batches",
					id: "application",
					completed: result.batch,
					lastAdvancedAt: input.command.occurredAt,
					state: result.done ? "completed" : "running",
				}),
			});
			return next.done ? { output: next } : yield* step.save(next);
		}),
});
