import { expect, it } from "bun:test";

import { SandboxRunError } from "@ryot-app/contract/errors";

import { toWorkflowError } from "#modules/imports/runtime/workflow-errors";

const rejection = { namespace: "plugin-media", key: "import-failure.missing-columns" };

it("explains a run with the plugin's rejection reason", () => {
	const error = toWorkflowError(
		new SandboxRunError({
			kind: "script-failure",
			message: "Workflow replay 0 failed",
			data: { reason: rejection, code: "operation-rejected" },
		}),
	);
	expect(error.reason).toEqual({ detail: rejection, code: "input-transformation-failed" });
});

it("leaves other sandbox failures without a reason", () => {
	const error = toWorkflowError(
		new SandboxRunError({
			kind: "script-failure",
			data: { code: "execution-limit" },
			message: "Workflow replay 0 failed",
		}),
	);
	expect(error.reason).toBeUndefined();
});
