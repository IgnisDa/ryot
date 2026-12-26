import {
	genericImportActivityReference,
	importActivityOperation,
} from "@ryot-io/plugin-backend-sdk/imports";
import { defineWorkflow, Effect } from "@ryot-io/plugin-backend-sdk/workflow";

import { catalogMessage } from "../../shared/messages.generated";
import { applyMediaSegment } from "../imports/application-segment";
import { MediaApplicationInput, MediaApplicationOutput } from "../imports/process";
import { appendMediaIssues } from "../imports/reports";

export default defineWorkflow({
	input: MediaApplicationInput,
	output: MediaApplicationOutput,
	slug: "media-import-application",
	checkpoint: MediaApplicationOutput,
	name: "Apply captured media batches",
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
			const next = { ...result, issues, incomplete: result.incomplete || !!checkpoint?.incomplete };
			yield* step.child("progress", genericImportActivityReference, {
				runId: input.runId,
				command: input.command,
				operation: importActivityOperation({
					kind: "writing",
					id: "application",
					completed: result.batch,
					lastAdvancedAt: input.command.occurredAt,
					unit: catalogMessage("import-unit.batches"),
					state: result.done ? "completed" : "running",
				}),
			});
			return next.done ? { output: next } : yield* step.save(next);
		}),
});
