import { JsonValue } from "@ryot-app/contract/schema/json";
import { httpCallResponseSchema } from "@ryot-app/plugin-backend-sdk/core";
import { workflowHostRequestSchema } from "@ryot-app/plugin-backend-sdk/workflow/protocol";
import { SANDBOX_LIMITS } from "@ryot-app/sandbox/protocol/limits";
import { Schema } from "effect";

import { HttpRateLimitPolicyDeclaration } from "#modules/plugins/catalog/http-rate-limits";

import {
	PROVIDER_HTTP_RETRY_AFTER_LIMIT_MS,
	ProviderHttpAdmissionDeclaration,
} from "./http-admission";
import { SandboxHttpHop } from "./runtime-host-functions";

export const SandboxHttpPolicy = Schema.Struct({
	hash: Schema.String,
	origin: Schema.String,
	durationMs: Schema.Int,
	matched: Schema.Literal(true),
	declaration: HttpRateLimitPolicyDeclaration,
});

export const SandboxHttpRateLimitResult = Schema.Struct({
	state: Schema.Literal("failure"),
	error: Schema.Struct({
		message: Schema.Literal("HTTP 429"),
		data: Schema.Struct({ ...httpCallResponseSchema.fields, status: Schema.Literal(429) }),
	}),
});

export const SandboxHttpTransientResult = Schema.Struct({
	state: Schema.Literal("failure"),
	error: Schema.Struct({
		message: Schema.String,
		data: Schema.Union([
			Schema.Struct({ code: Schema.Literal("external-uncertain") }),
			Schema.Struct({ ...httpCallResponseSchema.fields, status: Schema.Literals([502, 503, 504]) }),
		]),
	}),
});

const SandboxHttpPhase = Schema.Union([
	Schema.TaggedStruct("Admitting", {
		/** The slot this request already holds, so handing off to a workflow does not take a second one. */
		slotAtMs: Schema.optional(Schema.Int),
		rateLimit: Schema.NullOr(SandboxHttpRateLimitResult),
	}),
	Schema.TaggedStruct("ApplyingRateLimitBlock", {
		rateLimit: SandboxHttpRateLimitResult,
		declaration: ProviderHttpAdmissionDeclaration,
		delayMs: Schema.Int.check(
			Schema.isBetween({ minimum: 0, maximum: PROVIDER_HTTP_RETRY_AFTER_LIMIT_MS }),
		),
	}),
	Schema.TaggedStruct("BackingOffTransientFailure", {
		delayMs: Schema.Int.check(
			Schema.isBetween({ minimum: 0, maximum: SANDBOX_LIMITS.http.transientBackoffMs }),
		),
	}),
]);

export const SandboxHttpProgress = Schema.Struct({
	current: SandboxHttpHop,
	phase: SandboxHttpPhase,
	attempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
	networkAttempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
	admissionAttempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
	coordinationAttempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
	coordinationBackoffAttempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
	transientRetry: Schema.Int.check(
		Schema.isBetween({ minimum: 0, maximum: SANDBOX_LIMITS.http.transientRetries }),
	),
});
export type SandboxHttpProgress = typeof SandboxHttpProgress.Type;

export const ScriptInlineProgress = Schema.Union([
	Schema.TaggedStruct("Completed", { value: JsonValue, request: workflowHostRequestSchema }),
	Schema.TaggedStruct("Http", {
		progress: SandboxHttpProgress,
		request: workflowHostRequestSchema,
	}),
]);
export type ScriptInlineProgress = typeof ScriptInlineProgress.Type;
