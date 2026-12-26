import type { WorkflowIdentity } from "#platform/workflow/identity";

export const ingestionRootIdentity = (run: {
	readonly id: string;
	readonly integrationId: null | string;
}): WorkflowIdentity => ({
	executionId: run.id,
	workflowName:
		run.integrationId === null ? "ProcessImportRunWorkflow" : "ProcessIntegrationRunWorkflow",
});
