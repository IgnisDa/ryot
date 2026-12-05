import type { SandboxScriptMetadata } from "@ryot-app/contract/modules/scripts/schemas";
import type { WorkflowDurableCallRequest } from "@ryot-app/plugin-backend-sdk/workflow/protocol";

export const isDeclaredExecutableCall = (
	metadata: SandboxScriptMetadata,
	request: WorkflowDurableCallRequest,
): boolean => {
	if (request.kind === "host") {
		return true;
	}
	const kind = request.kind === "activity" ? "operation" : "workflow";
	const slug = request.kind === "activity" ? request.args.scriptSlug : request.args.workflowSlug;
	return (
		metadata.executableDependencies?.some(
			(dependency) => dependency.kind === kind && dependency.slug === slug,
		) ?? false
	);
};
