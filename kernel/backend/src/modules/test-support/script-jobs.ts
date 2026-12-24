import {
	TestSupportBadRequest,
	type TestSupportEnqueueSandboxBody,
	TestSupportNotFound,
} from "@ryot-io/contract/modules/test-support/schemas";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { sandboxContextError } from "@ryot-io/sandbox/protocol/limits";
import { generateId } from "better-auth";
import { Effect, Redacted, Schema } from "effect";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { makeAccountAdmission } from "#modules/mutations/account-admission";
import { dispatchAdmittedWorkflow } from "#modules/mutations/workflow-dispatch";
import { SandboxExecutionResult } from "#modules/scripts/executions/result";
import {
	SandboxWorkflowPinning,
	ScriptExecutionWorkflow,
} from "#modules/scripts/executions/workflow";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { AppConfig } from "#platform/config/service";
import {
	createWorkflowJobId,
	deriveJobIdSecret,
	resolveWorkflowJob,
} from "#platform/workflow/job-id";

import { workflowRunResult } from "./workflow-result";

const scriptNotFound = () =>
	new TestSupportNotFound({
		reason: { code: "resource-not-found", diagnostic: "Script not found" },
	});

const decodeResult = Schema.decodeUnknownEffect(SandboxExecutionResult);

/** Runs an installed script as a user would and reads its result by a job ID only that user holds. */
export const makeScriptJobs = Effect.gen(function* () {
	const config = yield* AppConfig;
	const engine = yield* WorkflowEngine;
	const scripts = yield* SandboxRepository;
	const pinning = yield* SandboxWorkflowPinning;
	const admission = yield* makeAccountAdmission;
	const jobIdSecret = deriveJobIdSecret(Redacted.value(config.server.adminAccessToken));

	const enqueue = Effect.fn("TestSupportScriptJobs.enqueue")(function* ({
		lane,
		scriptId,
		context = {},
		executingUserId,
	}: TestSupportEnqueueSandboxBody) {
		const contextError = sandboxContextError(context);
		if (contextError) {
			return yield* new TestSupportBadRequest({
				reason: { code: "invalid-request", diagnostic: contextError },
			});
		}
		const input = yield* Schema.decodeUnknownEffect(JsonValue)(context);
		const script = yield* scripts.getScript(scriptId);
		if (!script) {
			return yield* scriptNotFound();
		}
		const executionId = generateId();
		const userId = yield* admission.currentAccount(executingUserId);
		const subject = { userId, type: "user" as const };
		const resolved = yield* pinning
			.resolvePayload({ context, subject, scriptId, executionId }, "active")
			.pipe(Effect.catchTag("SandboxRunError", scriptNotFound));
		yield* dispatchAdmittedWorkflow(engine, ScriptExecutionWorkflow, userId, {
			executionId,
			discard: true,
			payload: {
				lane,
				input,
				subject,
				executionId,
				resultMode: "execution",
				resolutionMode: "exact",
				scriptId: resolved.scriptId,
				...(script.metadata.kind === "operation" ? { activity: true } : {}),
			},
		});
		return {
			executionId,
			jobId: createWorkflowJobId(jobIdSecret, { executionId }, executingUserId),
		};
	});

	const getResult = Effect.fn("TestSupportScriptJobs.getResult")(function* (
		executingUserId: UserId,
		jobId: string,
	) {
		const job = resolveWorkflowJob(jobIdSecret, executingUserId, jobId);
		if (!job) {
			return yield* new TestSupportNotFound({
				reason: { code: "resource-not-found", diagnostic: "Script job not found" },
			});
		}
		const result = workflowRunResult(
			yield* engine.poll(ScriptExecutionWorkflow, job.executionId),
			(output) => ({ output }),
		);
		if (result.status !== "completed") {
			return result;
		}
		const { harvest: _harvest, ...completed } = yield* decodeResult(result.output);
		return completed;
	});

	return { enqueue, getResult };
});
