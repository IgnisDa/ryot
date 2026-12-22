import {
	genericImportSealReference,
	genericImportWorkflowInputSchema,
	genericImportWorkflowResultSchema,
} from "@ryot-io/plugin-backend-sdk/imports";
import { defineWorkflow, Effect } from "@ryot-io/plugin-backend-sdk/workflow";

import { catalogMessage } from "../../shared/messages.generated";

export default defineWorkflow({
	slug: "workflow.browser",
	name: "Fixture browser ingestion",
	input: genericImportWorkflowInputSchema,
	output: genericImportWorkflowResultSchema,
	run: (input, step) =>
		Effect.gen(function* () {
			const { summary } = yield* step.child("seal", genericImportSealReference, {
				runId: input.runId,
				command: input.command,
				operation: { action: "seal" },
			});
			return { output: { summary, issues: [] } };
		}),
	integrationProviders: [
		{
			url: "full",
			lot: "browser",
			slug: "browser-playback",
			recognize: "recognize-page",
			settingsSchema: { fields: {} },
			page: ["title", "headings", "structured-data"],
			observe: { kind: "playback", minimumSeconds: 0 },
			name: catalogMessage("integration-provider.browser-playback.name"),
			description: catalogMessage("integration-provider.browser-playback.description"),
		},
		{
			url: "path",
			lot: "browser",
			page: ["title"],
			slug: "browser-activity",
			settingsSchema: { fields: {} },
			observe: { kind: "activity", minimumSeconds: 0 },
			name: catalogMessage("integration-provider.browser-activity.name"),
			description: catalogMessage("integration-provider.browser-activity.description"),
		},
	],
});
