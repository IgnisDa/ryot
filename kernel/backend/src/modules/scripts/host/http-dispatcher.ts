import { SandboxRunError } from "@ryot-io/contract/errors";
import type { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import { httpCallResponseSchema } from "@ryot-io/plugin-backend-sdk/core";
import {
	type WorkflowDurableCallRequest,
	type WorkflowDurableResult,
	workflowDurableResultSchema,
} from "@ryot-io/plugin-backend-sdk/workflow/protocol";
import { SandboxExecutionAuthority } from "@ryot-io/sandbox/host/authority";
import { toSandboxHostError } from "@ryot-io/sandbox/host/invocation";
import type { SandboxShortWait } from "@ryot-io/sandbox/host/short-wait";
import { SANDBOX_LIMITS } from "@ryot-io/sandbox/protocol/limits";
import { exponentialBackoffMs } from "@ryot-io/ts-utils/backoff";
import { Clock, Context, Duration, Effect, Layer, Schema } from "effect";
import { HttpClient } from "effect/http";
import { DurableClock } from "effect/workflow";
import type { WorkflowEngine, WorkflowInstance } from "effect/workflow/WorkflowEngine";

import {
	type HttpRateLimitAuthorityResolution,
	PluginHttpRateLimitAuthority,
} from "#modules/plugins/catalog/http-rate-limit-authority";
import type {
	ScriptHostImplementationMap,
	ScriptRunInput,
} from "#modules/scripts/authorization/capabilities";
import type { ScriptExecutionPrincipal } from "#modules/scripts/authorization/principal";
import type { ScriptExecutionWorkflowPayload } from "#modules/scripts/executions/workflow-payload";
import {
	dispatchSandboxHttpHop,
	durableHostFailure,
	hostCallScopeOf,
	prepareSandboxDurableHttpHop,
	sandboxHttpRedirectClassifier,
} from "#modules/scripts/host/durable-dispatcher";
import {
	PROVIDER_HTTP_RETRY_AFTER_LIMIT_MS,
	type ProviderHttpAdmissionDeclaration,
	ProviderHttpAdmissionService,
	providerHttpSpacingMs,
} from "#modules/scripts/host/http-admission";
import { ScriptHttpOrigins } from "#modules/scripts/host/http-origins";
import {
	executeSandboxHttp,
	prepareSandboxHttpRequest,
	type SandboxHttpHop,
	SandboxHttpRedirect,
} from "#modules/scripts/host/runtime-host-functions";
import { makeActivity } from "#platform/workflow/scope";

import {
	SandboxHttpPolicy,
	type SandboxHttpProgress,
	SandboxHttpRateLimitResult,
	SandboxHttpTransientResult,
} from "./http-progress";

type HostRequest = Extract<WorkflowDurableCallRequest, { readonly kind: "host" }>;

type MatchedHttpRateLimit = Extract<HttpRateLimitAuthorityResolution, { readonly matched: true }>;

type SandboxHttpDispatcherValue = {
	readonly dispatch: (
		request: HostRequest,
		payload: ScriptExecutionWorkflowPayload,
		principal: ScriptExecutionPrincipal,
		executionId: string,
		startedAt: string,
		progress?: SandboxHttpProgress,
	) => Effect.Effect<WorkflowDurableResult, SandboxRunError, WorkflowEngine | WorkflowInstance>;
	readonly inline: (
		request: HostRequest,
		payload: ScriptExecutionWorkflowPayload,
		principal: ScriptExecutionPrincipal,
		executionId: string,
		startedAt: string,
		wait: SandboxShortWait,
		checkpoint: (progress: SandboxHttpProgress) => Effect.Effect<void>,
	) => Effect.Effect<null | WorkflowDurableResult, SandboxRunError>;
};

const HttpRateLimitResolution = Schema.Union([
	SandboxHttpPolicy,
	Schema.Struct({
		durationMs: Schema.Int,
		matched: Schema.Literal(false),
		origin: Schema.optional(Schema.String),
		reason: Schema.Literals(["invalid-url", "non-http-url", "undeclared-origin"]),
	}),
]);

const HttpNetworkAttempt = Schema.Struct({
	durationMs: Schema.Int,
	responseTimeMs: Schema.Int,
	outcome: Schema.Union([
		Schema.TaggedStruct("completed", { result: workflowDurableResultSchema }),
		SandboxHttpRedirect,
	]),
});

/** The call would wait longer than its run may; `failure` is the response it wanted to retry. */
class SandboxHttpWaitRefused extends Schema.TaggedError<
	SandboxHttpWaitRefused,
	{ readonly brand: unique symbol }
>()("SandboxHttpWaitRefused", { failure: Schema.NullOr(workflowDurableResultSchema) }) {}

const waitRefused = new SandboxHttpWaitRefused({ failure: null });

type HttpCall = {
	/** Tells the call's steps apart from those of other calls of its execution. */
	readonly index: number;
	readonly lane: ExecutionLane;
	readonly executionId: string;
	readonly prepare: ReturnType<typeof prepareSandboxDurableHttpHop>;
	readonly send: (
		current: SandboxHttpHop,
	) => Effect.Effect<(typeof HttpNetworkAttempt.Type)["outcome"], SandboxRunError>;
};

/** How a call waits and records its steps: as workflow activities, or live inside a sandbox run. */
type HttpSettlement<R> = {
	/** How far off a slot the call may take, when it could not wait for a later one. */
	readonly reserveAheadMs: () => number | undefined;
	/** Whether there is time for another whole request after this delay. */
	readonly retriesAfter: (delayMs: number) => boolean;
	/** Runs before every request. */
	readonly authorize: Effect.Effect<void, SandboxRunError>;
	readonly checkpoint: (progress: SandboxHttpProgress) => Effect.Effect<void>;
	readonly pause: (durationMs: number) => Effect.Effect<void, SandboxHttpWaitRefused>;
	readonly sleep: (backoff: {
		readonly name: string;
		/** Whether a workflow leaves memory for the wait, however short. */
		readonly suspends: boolean;
		readonly durationMs: number;
	}) => Effect.Effect<void, SandboxHttpWaitRefused, R>;
	readonly step: <
		Success extends Schema.Codec<unknown, unknown>,
		Failure extends Schema.Codec<unknown, unknown>,
	>(operation: {
		readonly name: string;
		readonly error: Failure;
		readonly success: Success;
		readonly execute: Effect.Effect<Success["Type"], Failure["Type"] | SandboxHttpWaitRefused>;
	}) => Effect.Effect<Success["Type"], Failure["Type"] | SandboxHttpWaitRefused, R>;
};

const liveSettlement = (
	{ wait }: Pick<SandboxShortWait, "wait">,
	options: Pick<HttpSettlement<never>, "checkpoint" | "retriesAfter" | "reserveAheadMs">,
): HttpSettlement<never> => {
	const pause = (durationMs: number) =>
		Effect.flatMap(wait(durationMs), (waited) => (waited ? Effect.void : waitRefused));
	return {
		...options,
		pause,
		authorize: Effect.void,
		step: ({ execute }) => execute,
		sleep: ({ durationMs }) => pause(durationMs),
	};
};

class HttpAdmissionCoordinationError extends Schema.TaggedError<
	HttpAdmissionCoordinationError,
	{ readonly brand: unique symbol }
>()("HttpAdmissionCoordinationError", { stage: Schema.String }) {}

const SANDBOX_HTTP_RATE_LIMITED_MESSAGE =
	"httpCall could not be sent in time: the service's rate limit is used up";

const bounded = (value: string, length: number) => value.slice(0, length);

const policyLogFields = (policy: MatchedHttpRateLimit) => ({
	origin: bounded(policy.origin, 256),
	policyKey: bounded(policy.declaration.key, 128),
});

const resolutionLogFields = (resolution: HttpRateLimitAuthorityResolution) => {
	if (resolution.matched) {
		return policyLogFields(resolution);
	}
	return resolution.origin ? { origin: bounded(resolution.origin, 256) } : {};
};

const admissionDeclaration = (policy: MatchedHttpRateLimit): ProviderHttpAdmissionDeclaration => ({
	key: policy.declaration.key,
	requests: policy.declaration.requests,
	intervalMs: policy.declaration.intervalMs,
});

const coordinationError = (stage: string) => () => new HttpAdmissionCoordinationError({ stage });

const admissionFailure = (stage: string) => ({
	ProviderHttpAdmissionUnavailable: coordinationError(stage),
});

const coordinator = <PauseE, PauseR>(
	executionId: string,
	pause: (backoffMs: number) => Effect.Effect<void, PauseE, PauseR>,
) => {
	let failureStreak = 0;
	let failureActive = false;
	return <A, R>(
		stage: string,
		run: () => Effect.Effect<A, SandboxHttpWaitRefused | HttpAdmissionCoordinationError, R>,
	) =>
		Effect.gen(function* () {
			for (;;) {
				const outcome = yield* run().pipe(
					Effect.map((value) => ({ value, success: true as const })),
					Effect.catchTag("HttpAdmissionCoordinationError", (error) =>
						Effect.succeed({ error, success: false as const }),
					),
				);
				if (outcome.success) {
					if (failureActive) {
						yield* Effect.logInfo("sandbox HTTP admission coordination recovered").pipe(
							Effect.annotateLogs({
								status: "recovered",
								stage: bounded(stage, 32),
								sandboxWorkflowExecutionId: executionId,
							}),
						);
					}
					failureStreak = 0;
					failureActive = false;
					return outcome.value;
				}
				failureStreak += 1;
				if (!failureActive) {
					failureActive = true;
					yield* Effect.logWarning("sandbox HTTP admission coordination failed").pipe(
						Effect.annotateLogs({
							status: "failed",
							sandboxWorkflowExecutionId: executionId,
							stage: bounded(outcome.error.stage, 32),
						}),
					);
				}
				yield* pause(
					exponentialBackoffMs(failureStreak, SANDBOX_LIMITS.http.coordinationBackoffMs),
				);
			}
		});
};

const networkAttemptLogLevel = (result: WorkflowDurableResult) => {
	if (result.state === "success") {
		return "Debug" as const;
	}
	const status: unknown =
		result.error.data && typeof result.error.data === "object"
			? Reflect.get(result.error.data, "status")
			: undefined;
	if (typeof status === "number") {
		return status >= 500 ? ("Warn" as const) : ("Debug" as const);
	}
	return "Error" as const;
};

const IDEMPOTENT_HTTP_METHODS = new Set(["GET", "PUT", "HEAD", "DELETE", "OPTIONS"]);

const retryAfterMs = (headers: Readonly<Record<string, string>>, responseTimeMs: number) => {
	const retryAfter = Object.entries(headers).find(
		([name]) => name.toLowerCase() === "retry-after",
	)?.[1];
	if (retryAfter === undefined) {
		return undefined;
	}
	const value = retryAfter.trim();
	if (/^\d+$/.test(value)) {
		return Number(value) * 1_000;
	}
	const date =
		/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(
			value,
		)
			? Date.parse(value)
			: Number.NaN;
	return Number.isFinite(date) && date >= 0 && new Date(date).toUTCString() === value
		? Math.max(0, date - responseTimeMs)
		: undefined;
};

const rateLimitDelayMs = (
	result: typeof SandboxHttpRateLimitResult.Type,
	responseTimeMs: number,
	intervalMs: number,
) =>
	Math.min(
		PROVIDER_HTTP_RETRY_AFTER_LIMIT_MS,
		retryAfterMs(result.error.data.headers, responseTimeMs) ?? intervalMs,
	);

const transientDelayMs = (
	result: typeof SandboxHttpTransientResult.Type,
	responseTimeMs: number,
	retry: number,
) => {
	const limit = SANDBOX_LIMITS.http.transientBackoffMs;
	const data = result.error.data;
	return Math.min(
		limit,
		("headers" in data ? retryAfterMs(data.headers, responseTimeMs) : undefined) ??
			exponentialBackoffMs(retry, limit),
	);
};

const retriesTransientFailures = (hop: SandboxHttpHop) =>
	hop.idempotent ?? IDEMPOTENT_HTTP_METHODS.has(hop.method);

const makeHttpCalls = Effect.gen(function* () {
	const httpClient = yield* HttpClient.HttpClient;
	const admission = yield* ProviderHttpAdmissionService;
	const rateLimitAuthority = yield* PluginHttpRateLimitAuthority;
	const origins = yield* ScriptHttpOrigins;
	const classify = sandboxHttpRedirectClassifier(rateLimitAuthority.resolve);
	const resolveNow = (executionId: string, url: string) =>
		Effect.gen(function* () {
			const startedAtMs = yield* Clock.currentTimeMillis;
			const resolution = yield* rateLimitAuthority.resolve(url);
			return {
				...resolution,
				durationMs: Math.max(0, (yield* Clock.currentTimeMillis) - startedAtMs),
			};
		}).pipe(
			Effect.catchTags({
				DbError: coordinationError("resolve"),
				PluginValidationError: coordinationError("resolve"),
			}),
			Effect.tap((resolution) =>
				Effect.logTrace("sandbox HTTP policy resolution completed").pipe(
					Effect.annotateLogs({
						stage: "resolve",
						durationMs: resolution.durationMs,
						sandboxWorkflowExecutionId: executionId,
						status: resolution.matched ? "matched" : resolution.reason,
						...resolutionLogFields(resolution),
					}),
				),
			),
		);

	const settle = Effect.fnUntraced(function* <R>(
		call: HttpCall,
		settlement: HttpSettlement<R>,
		progress?: SandboxHttpProgress,
	) {
		const { index, executionId } = call;
		let rateLimitCount = 0;
		let state: SandboxHttpProgress;
		if (progress) {
			state = progress;
		} else {
			const prepared = yield* call.prepare;
			if (prepared._tag === "completed") {
				return prepared.result;
			}
			state = {
				attempt: 0,
				networkAttempt: 0,
				transientRetry: 0,
				admissionAttempt: 0,
				coordinationAttempt: 0,
				current: prepared.current,
				coordinationBackoffAttempt: 0,
				phase: { rateLimit: null, _tag: "Admitting" },
			};
		}
		let failure: null | WorkflowDurableResult = null;
		const refused = Effect.mapError((error: SandboxHttpWaitRefused) =>
			failure === null ? error : new SandboxHttpWaitRefused({ failure }),
		);
		const next = (
			counter: "admissionAttempt" | "coordinationAttempt" | "coordinationBackoffAttempt",
		) => {
			const value = state[counter];
			state = { ...state, [counter]: value + 1 };
			return value;
		};
		const save = () => settlement.checkpoint(state);
		const pause = (durationMs: number) =>
			Effect.andThen(save(), refused(settlement.pause(Math.max(0, durationMs))));
		const sleep = (name: string, durationMs: number, suspends: boolean) =>
			Effect.andThen(
				save(),
				refused(settlement.sleep({ suspends, durationMs, name: `sandbox-http-${index}-${name}` })),
			);

		const coordinateDurably = coordinator(executionId, (backoffMs) =>
			sleep(`coordination-backoff-${next("coordinationBackoffAttempt")}`, backoffMs, true),
		);

		const coordinate = <Success extends Schema.Codec<unknown, unknown>>(
			stage: string,
			success: Success,
			execute: () => Effect.Effect<Success["Type"], HttpAdmissionCoordinationError>,
		) =>
			coordinateDurably(stage, () =>
				settlement.step({
					success,
					execute: execute(),
					error: HttpAdmissionCoordinationError,
					name: `sandbox-http-${index}-${stage}-${next("coordinationAttempt")}`,
				}),
			);

		const finishBlock = Effect.fnUntraced(function* (
			phase: Extract<SandboxHttpProgress["phase"], { readonly _tag: "ApplyingRateLimitBlock" }>,
		) {
			yield* coordinate("block", Schema.Void, () =>
				admission
					.block(phase.declaration, phase.delayMs)
					.pipe(Effect.catchTags(admissionFailure("block"))),
			);
			state = {
				...state,
				attempt: state.attempt + 1,
				phase: { _tag: "Admitting", rateLimit: phase.rateLimit },
			};
		});

		// A request nobody waits for takes a slot only once it is next, so a backlog never puts one a
		// person waits for behind it.
		const takeSlot = Effect.fnUntraced(function* (policy: MatchedHttpRateLimit) {
			const declaration = admissionDeclaration(policy);
			const spacingMs = providerHttpSpacingMs(declaration);
			for (;;) {
				const limitMs = settlement.reserveAheadMs();
				const queues = call.lane !== "interactive" && spacingMs <= (limitMs ?? spacingMs);
				const slot = yield* admission
					.reserve(declaration, queues ? spacingMs : limitMs)
					.pipe(Effect.catchTags(admissionFailure("reserve")));
				if (slot.granted) {
					return slot.waitMs;
				}
				yield* pause(Math.max(1, queues ? slot.waitMs - spacingMs : slot.waitMs));
			}
		});

		// Waits stay in memory: a suspended workflow replays its journal on every wake. An admission
		// re-executed without its checkpoint only takes a later slot.
		const admit = (current: SandboxHttpHop) =>
			coordinateDurably("admission", () => {
				const execute = Effect.gen(function* () {
					const resolution = yield* resolveNow(executionId, current.url);
					if (!resolution.matched) {
						return resolution;
					}
					const now = yield* Clock.currentTimeMillis;
					const held = state.phase._tag === "Admitting" ? state.phase.slotAtMs : undefined;
					const waitMs =
						held !== undefined && held > now ? held - now : yield* takeSlot(resolution);
					if (waitMs > 0) {
						if (state.phase._tag === "Admitting") {
							const slotAtMs = (yield* Clock.currentTimeMillis) + waitMs;
							state = { ...state, phase: { ...state.phase, slotAtMs } };
						}
						yield* Effect.logDebug("sandbox HTTP admission waiting").pipe(
							Effect.annotateLogs({
								waitMs,
								stage: "reserve",
								status: "waiting",
								...policyLogFields(resolution),
								sandboxWorkflowExecutionId: executionId,
							}),
						);
						yield* pause(waitMs);
					}
					return resolution;
				});
				return settlement.step({
					execute,
					success: HttpRateLimitResolution,
					error: HttpAdmissionCoordinationError,
					name: `sandbox-http-${index}-admission-${next("admissionAttempt")}`,
				});
			});

		const runNetworkAttempt = (policy: null | MatchedHttpRateLimit, current: SandboxHttpHop) => {
			state = { ...state, networkAttempt: state.networkAttempt + 1 };
			const attempt = state.networkAttempt;
			return settlement.step({
				error: SandboxRunError,
				success: HttpNetworkAttempt,
				name: `sandbox-http-${index}-network-${attempt}`,
				execute: Effect.gen(function* () {
					yield* settlement.authorize;
					if (policy) {
						yield* admission
							.sending(admissionDeclaration(policy))
							.pipe(
								Effect.catchTag("ProviderHttpAdmissionUnavailable", (error) =>
									Effect.logWarning("sandbox HTTP send was not recorded", error.message),
								),
							);
					}
					const startedAtMs = yield* Clock.currentTimeMillis;
					const outcome = yield* call.send(current);
					const responseTimeMs = yield* Clock.currentTimeMillis;
					const durationMs = Math.max(0, responseTimeMs - startedAtMs);
					yield* Effect.logWithLevel(
						outcome._tag === "completed" ? networkAttemptLogLevel(outcome.result) : "Debug",
					)("sandbox HTTP network attempt completed").pipe(
						Effect.annotateLogs({
							attempt,
							durationMs,
							stage: "network",
							sandboxWorkflowExecutionId: executionId,
							status: outcome._tag === "completed" ? outcome.result.state : outcome._tag,
							...(policy ? policyLogFields(policy) : {}),
						}),
					);
					return { outcome, durationMs, responseTimeMs };
				}).pipe(
					Effect.withSpan("sandbox.http.network-attempt", {
						attributes: policy
							? {
									attempt,
									"policy.origin": bounded(policy.origin, 256),
									"policy.key": bounded(policy.declaration.key, 128),
								}
							: { attempt },
					}),
				),
			});
		};

		for (;;) {
			yield* save();
			const phase = state.phase;
			if (phase._tag === "ApplyingRateLimitBlock") {
				yield* finishBlock(phase);
				continue;
			}
			if (phase._tag === "BackingOffTransientFailure") {
				yield* sleep(`transient-backoff-${state.transientRetry}`, phase.delayMs, false);
				state = { ...state, phase: { rateLimit: null, _tag: "Admitting" } };
				continue;
			}
			const current = state.current;
			let policy: null | MatchedHttpRateLimit = null;
			const admitted = yield* admit(current);
			if (admitted.matched) {
				policy = admitted;
			}
			if (policy === null && phase.rateLimit) {
				return phase.rateLimit;
			}
			const attempted: typeof HttpNetworkAttempt.Type = yield* runNetworkAttempt(policy, current);
			if (attempted.outcome._tag === "redirected") {
				state = {
					...state,
					attempt: 0,
					current: attempted.outcome.next,
					phase: { rateLimit: null, _tag: "Admitting" },
				};
				continue;
			}
			const result = attempted.outcome.result;
			const retry = state.transientRetry + 1;
			if (
				Schema.is(SandboxHttpTransientResult)(result) &&
				retry <= SANDBOX_LIMITS.http.transientRetries &&
				retriesTransientFailures(current)
			) {
				const delayMs = transientDelayMs(result, attempted.responseTimeMs, retry);
				if (!settlement.retriesAfter(delayMs)) {
					return result;
				}
				failure = result;
				yield* Effect.logWarning("sandbox HTTP request failed transiently").pipe(
					Effect.annotateLogs({
						attempt: retry,
						waitMs: delayMs,
						stage: "transient",
						status: "retrying",
						sandboxWorkflowExecutionId: executionId,
						...(policy ? policyLogFields(policy) : {}),
					}),
				);
				state = {
					...state,
					transientRetry: retry,
					phase: { delayMs, _tag: "BackingOffTransientFailure" },
				};
				continue;
			}
			if (policy === null || !Schema.is(SandboxHttpRateLimitResult)(result)) {
				return result;
			}
			failure = result;
			const delayMs = rateLimitDelayMs(
				result,
				attempted.responseTimeMs,
				policy.declaration.intervalMs,
			);
			rateLimitCount += 1;
			yield* Effect.logWarning("sandbox HTTP request rate limited").pipe(
				Effect.annotateLogs({
					waitMs: delayMs,
					stage: "rate-limit",
					status: "rate-limited",
					...policyLogFields(policy),
					attempt: rateLimitCount,
					sandboxWorkflowExecutionId: executionId,
				}),
			);
			state = {
				...state,
				phase: {
					delayMs,
					rateLimit: result,
					_tag: "ApplyingRateLimitBlock",
					declaration: admissionDeclaration(policy),
				},
			};
		}
	});

	const durableCall = (
		request: HostRequest,
		payload: ScriptExecutionWorkflowPayload,
		principal: ScriptExecutionPrincipal,
		executionId: string,
		startedAt: string,
	): HttpCall => {
		const scope = hostCallScopeOf(payload, principal, executionId, startedAt);
		return {
			executionId,
			lane: payload.lane,
			index: request.index,
			prepare: prepareSandboxDurableHttpHop(request, scope),
			send: (current) =>
				dispatchSandboxHttpHop(request, scope, current, classify, origins.permit).pipe(
					Effect.provideService(HttpClient.HttpClient, httpClient),
				),
		};
	};

	const directCall = (
		input: ScriptRunInput,
		...[method, url, options]: Parameters<typeof prepareSandboxHttpRequest>
	): HttpCall => ({
		index: 0,
		lane: input.lane,
		executionId: input.executionId,
		prepare: prepareSandboxHttpRequest(method, url, options).pipe(
			Effect.match({
				onSuccess: (current) => ({ current, _tag: "prepared" as const }),
				onFailure: (error) => ({
					_tag: "completed" as const,
					result: durableHostFailure(error.message, error.data),
				}),
			}),
		),
		send: (current) =>
			executeSandboxHttp(current, classify, origins.permit, input).pipe(
				Effect.provideService(HttpClient.HttpClient, httpClient),
				Effect.match({
					onFailure: (error) => ({
						_tag: "completed" as const,
						result: durableHostFailure(error.message, error.data),
					}),
					onSuccess: (hop) =>
						hop._tag === "completed"
							? {
									_tag: "completed" as const,
									result: { value: hop.result, state: "success" as const },
								}
							: hop,
				}),
			),
	});

	return { settle, directCall, durableCall };
});

const makeDirectWait = Effect.map(Clock.Clock, (clock) => {
	const endsAt = clock.currentTimeMillisUnsafe() + SANDBOX_LIMITS.http.directWaitMs;
	const remaining = () => Math.max(0, endsAt - clock.currentTimeMillisUnsafe());
	return {
		remaining,
		wait: (durationMs: number) =>
			durationMs > remaining()
				? Effect.succeed(false)
				: Effect.as(Effect.sleep(Duration.millis(durationMs)), true),
	};
});

/**
 * Sends `httpCall` for runs outside a workflow. Such a run keeps its sandbox slot and its deadline
 * runs on while it waits, so the call fails when its next request could not start within
 * `SANDBOX_LIMITS.http.directWaitMs`, or when a retry could not also finish within it.
 */
export const makeDirectHttpCall = Effect.gen(function* () {
	const { settle, directCall } = yield* makeHttpCalls;
	const call: ScriptHostImplementationMap["httpCall"] = (input, method, url, options) =>
		Effect.flatMap(makeDirectWait, (direct) =>
			settle(
				directCall(input, method, url, options),
				liveSettlement(direct, {
					checkpoint: () => Effect.void,
					reserveAheadMs: direct.remaining,
					retriesAfter: (delayMs) => delayMs + SANDBOX_LIMITS.http.timeoutMs <= direct.remaining(),
				}),
			),
		).pipe(
			Effect.catchTag("SandboxHttpWaitRefused", ({ failure }) =>
				Effect.succeed(failure ?? durableHostFailure(SANDBOX_HTTP_RATE_LIMITED_MESSAGE)),
			),
			Effect.mapError(toSandboxHostError),
			Effect.flatMap((result) =>
				result.state === "success"
					? Schema.decodeUnknownEffect(httpCallResponseSchema)(result.value).pipe(Effect.orDie)
					: Effect.fail(result.error),
			),
		);
	return call;
});

const makeSandboxHttpDispatcher = Effect.gen(function* () {
	const { settle, durableCall } = yield* makeHttpCalls;
	const executionAuthority = yield* SandboxExecutionAuthority;
	return {
		inline: (request, payload, principal, executionId, startedAt, wait, checkpoint) =>
			settle(
				durableCall(request, payload, principal, executionId, startedAt),
				liveSettlement(wait, {
					checkpoint,
					retriesAfter: () => true,
					reserveAheadMs: () => undefined,
				}),
			).pipe(Effect.catchTag("SandboxHttpWaitRefused", () => Effect.succeed(null))),
		dispatch: (request, payload, principal, executionId, startedAt, progress) => {
			const settlement: HttpSettlement<WorkflowEngine | WorkflowInstance> = {
				retriesAfter: () => true,
				checkpoint: () => Effect.void,
				reserveAheadMs: () => undefined,
				authorize: Effect.asVoid(executionAuthority.resolve(principal)),
				pause: (durationMs) => Effect.sleep(Duration.millis(durationMs)),
				sleep: ({ name, suspends, durationMs }) =>
					DurableClock.sleep({
						name,
						duration: Duration.millis(durationMs),
						...(suspends ? { inMemoryThreshold: Duration.millis(1) } : {}),
					}),
				step: ({ execute, ...operation }) =>
					makeActivity({
						...operation,
						execute: execute.pipe(
							Effect.catchIf((error) => error instanceof SandboxHttpWaitRefused, Effect.die),
						),
					}),
			};
			return settle(
				durableCall(request, payload, principal, executionId, startedAt),
				settlement,
				progress,
			).pipe(Effect.catchTag("SandboxHttpWaitRefused", Effect.die));
		},
	} satisfies SandboxHttpDispatcherValue;
});

export class SandboxHttpDispatcher extends Context.Service<
	SandboxHttpDispatcher,
	SandboxHttpDispatcherValue
>()("@ryot-io/kernel-backend/modules/scripts/host/http-dispatcher/SandboxHttpDispatcher", {
	make: makeSandboxHttpDispatcher,
}) {
	static readonly layer = Layer.effect(this, this.make);
}
