import { type SandboxRunError, toSandboxRunError } from "@ryot-io/contract/errors";
import { Duration, Effect, Result, Schema } from "effect";

import { ScriptExecutionService } from "#modules/scripts/executions/service";
import { makeJobKind } from "#platform/jobs/queue";
import type { JobContext } from "#platform/jobs/worker";

import { EnrichmentRequests } from "./requests";

export const makeEnrichmentJobKind = (name: string) =>
	makeJobKind(name, {
		maxAttempts: 3,
		concurrency: 8,
		backoff: Duration.seconds(5),
		payload: Schema.Struct({ requestId: Schema.String }),
	});

export type EnrichmentJobKind = ReturnType<typeof makeEnrichmentJobKind>;

const retryable = (failure: SandboxRunError) =>
	failure.data === undefined && (failure.kind === "infrastructure" || failure.kind === "timeout");

/**
 * One attempt of an enrichment request. A retryable failure fails the job so it runs again; anything
 * else settles the request here, and the job is done. Returns what a successful attempt produced.
 */
export const runEnrichmentRequest = Effect.fn("runEnrichmentRequest")(function* <
	Payload,
	A,
	R,
>(input: {
	readonly job: JobContext;
	readonly requestId: string;
	readonly kind: EnrichmentJobKind;
	readonly payload: Schema.Decoder<Payload>;
	readonly run: (
		payload: Payload,
		attempt: number,
	) => Effect.Effect<A, { readonly message: string }, R>;
}) {
	const requests = yield* EnrichmentRequests;
	const sandbox = yield* ScriptExecutionService;
	const { requestId } = input;
	const { attempt } = input.job;
	const row = yield* requests
		.get(requestId)
		.pipe(Effect.mapError((error) => toSandboxRunError(error, "infrastructure")));
	if (!row || row.state === "succeeded" || row.state === "failed" || row.state === "cancelled") {
		return null;
	}
	const release = sandbox
		.releaseWorkflowRegistration(requestId)
		.pipe(
			Effect.catchCause((cause) => Effect.logWarning("Enrichment request release failed", cause)),
		);
	const payload = yield* Schema.decodeUnknownEffect(input.payload)(row.payload).pipe(Effect.result);
	if (Result.isFailure(payload)) {
		yield* requests.update(requestId, { state: "failed", failureKind: "invalid-input" });
		yield* release;
		return null;
	}
	yield* requests.update(requestId, { attempt, state: "running", failureKind: null });
	const result = yield* input.run(payload.success, attempt).pipe(
		Effect.mapError((error) => toSandboxRunError(error, "infrastructure")),
		Effect.result,
	);
	if (Result.isSuccess(result)) {
		yield* requests.update(requestId, { attempt, failureKind: null, state: "succeeded" });
		yield* release;
		return result.success;
	}
	const { failure } = result;
	if (retryable(failure) && attempt < input.kind.maxAttempts) {
		yield* requests.update(requestId, { attempt, state: "retrying", failureKind: failure.kind });
		return yield* failure;
	}
	yield* Effect.logWarning("Enrichment request failed", {
		attempt,
		requestId,
		kind: failure.kind,
		message: failure.message,
		operation: row.operation,
	});
	yield* requests.update(requestId, { attempt, state: "failed", failureKind: failure.kind });
	yield* release;
	return null;
});
