import {
	genericImportApplyReference,
	genericImportCaptureReference,
	genericImportSealReference,
	genericImportWorkflowInputSchema,
	genericImportWorkflowResultSchema,
} from "@ryot-io/plugin-backend-sdk/imports";
import {
	defineOperationReference,
	defineWorkflow,
	Effect,
} from "@ryot-io/plugin-backend-sdk/workflow";

import { catalogMessage } from "../../shared/messages.generated";
import { recordObservationsInput, recordObservationsResult } from "../lib/observations";

const recordObservations = defineOperationReference({
	input: recordObservationsInput,
	output: recordObservationsResult,
	operationSlug: "record-observations",
});

export default defineWorkflow({
	slug: "workflow.browser",
	name: "Fixture browser ingestion",
	input: genericImportWorkflowInputSchema,
	output: genericImportWorkflowResultSchema,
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
	run: (input, step) =>
		Effect.gen(function* () {
			const attribution = { runId: input.runId, command: input.command };
			const { chunkHandles } = yield* step.activity("record", recordObservations, {
				artifactHandle: input.sourcePayloadHandle,
			});
			for (const [ordinal, handle] of chunkHandles.entries()) {
				const { captureId, inputFingerprint } = yield* step.child(
					`capture-${ordinal}`,
					genericImportCaptureReference,
					{
						...attribution,
						operation: {
							handle,
							ordinal,
							checkpoint: {},
							action: "capture",
							phase: "application",
							captureId: `observations-${ordinal}`,
						},
					},
				);
				yield* step.child(`apply-${ordinal}`, genericImportApplyReference, {
					...attribution,
					operation: {
						ordinal,
						captureId,
						action: "apply",
						inputFingerprint,
						batchId: `observations-${ordinal}`,
					},
				});
			}
			const { summary } = yield* step.child("seal", genericImportSealReference, {
				...attribution,
				operation: { action: "seal" },
			});
			return { output: { summary, issues: [] } };
		}),
});
