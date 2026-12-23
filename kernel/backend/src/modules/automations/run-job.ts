import {
	AutomationRetryPolicy,
	AutomationRun,
	type ScriptRun,
} from "@ryot-io/contract/modules/automations/lifecycle";
import { AutomationRunId } from "@ryot-io/contract/schema/brands";
import { decodeStoredSchema } from "@ryot-io/contract/schema/core";
import { Schema } from "effect";

import { makeJobKind } from "#platform/jobs/queue";

export const toAutomationRun = (run: ScriptRun) =>
	decodeStoredSchema(
		{
			id: run.id,
			status: run.status,
			hookName: run.hookName,
			hookSlug: run.hookSlug,
			pluginId: run.pluginId,
			queuedAt: run.queuedAt,
			startedAt: run.startedAt,
			triggerId: run.triggerId,
			finishedAt: run.finishedAt,
			scriptSlug: run.scriptSlug,
			skipReason: run.skipReason,
			targetOwners: run.targetOwners,
			sandboxScriptId: run.sandboxScriptId,
			executionUserId: run.executionUserId,
			pluginRevisionId: run.pluginRevisionId,
			artifactsExpireAt: run.artifactsExpireAt,
			scriptContentHash: run.scriptContentHash,
			pluginConfigRevisionId: run.pluginConfigRevisionId,
		},
		AutomationRun,
		`Invalid automation run ${run.id}`,
	);

export const queuedScriptRun = ({
	status: _status,
	startedAt: _startedAt,
	finishedAt: _finishedAt,
	skipReason: _skipReason,
	...run
}: AutomationRun) => ({ ...run, kind: "after-hook" as const });

/** One after-hook run. The job carries the hook's retry policy as its own attempts and backoff. */
const ScriptRunPayload = Schema.Struct({
	runId: AutomationRunId,
	externalIdempotency: AutomationRetryPolicy.fields.externalIdempotency,
});
export type ScriptRunPayload = typeof ScriptRunPayload.Type;

export const ScriptRunJob = makeJobKind("script-run", { payload: ScriptRunPayload });
