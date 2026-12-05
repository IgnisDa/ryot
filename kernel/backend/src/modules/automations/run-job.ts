import { AutomationRetryPolicy } from "@ryot-app/contract/modules/automations/lifecycle";
import { AutomationRunId } from "@ryot-app/contract/schema/brands";
import { Schema } from "effect";

import { makeJobKind } from "#platform/jobs/queue";

/** One after-hook run. The job carries the hook's retry policy as its own attempts and backoff. */
export const ScriptRunPayload = Schema.Struct({
	runId: AutomationRunId,
	externalIdempotency: AutomationRetryPolicy.fields.externalIdempotency,
});
export type ScriptRunPayload = typeof ScriptRunPayload.Type;

export const ScriptRunJob = makeJobKind("script-run", { payload: ScriptRunPayload });
