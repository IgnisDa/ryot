import type { TimeoutError } from "@ryot-io/contract/errors";
import { SandboxRunError } from "@ryot-io/contract/errors";
import type { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import type { WorkflowReplayJournalEntry } from "@ryot-io/plugin-backend-sdk/workflow/protocol";
import { exponentialBackoffMs } from "@ryot-io/ts-utils/backoff";
import { jsonValueEquals } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import {
	Cause,
	Clock,
	Context,
	Deferred,
	Effect,
	Exit,
	Layer,
	Result,
	Schedule,
	Schema,
	Scope,
	Semaphore,
} from "effect";
import { SecureRandom } from "effect/crypto";

import { SANDBOX_LIMITS } from "../protocol/limits";
import {
	SIDECAR_GENERATION_MAX,
	SIDECAR_PROTOCOL_LIMITS,
	type SidecarDoneFrame,
	sidecarLane,
	type SidecarRunFrame,
	SidecarTier,
} from "../protocol/messages";
import { type SandboxAdmissionLease, SandboxSidecarAdmission } from "./admission";
import { SandboxExecutionAuthority, SandboxTrust } from "./authority";
import { catchNonInterrupt } from "./catch-non-interrupt";
import { SandboxSidecarClient } from "./client";
import { SandboxHostCallScope, SandboxHostConfig } from "./config";
import type { SandboxHostCallGateRegistration, SandboxHostResultDelivery } from "./host-call-gate";
import type { SandboxInlineProgress } from "./inline-progress";
import { isResidentInstance, residentInstance, sandboxInstanceKey } from "./instance";
import { isolateBytes } from "./memory-plan";
import {
	recordSandboxActiveExecutions,
	recordSandboxAdmission,
	recordSandboxExecutionUsage,
	recordSandboxSidecarEvent,
	recordSandboxSidecarGauges,
	recordSandboxSidecarHostCall,
	sandboxMetricKind,
} from "./metrics";
import { type SandboxPrincipal, sandboxUserIsolationIdentity } from "./principal";
import { SandboxSidecarQuarantine } from "./quarantine";
import { type SandboxRecoveryIdentity, SandboxRecoveryStore } from "./recovery-store";
import { selectSnapshotTier } from "./snapshot-tier";

export type SandboxSidecarRun<A = void> = {
	readonly pinHash: string;
	readonly lane: ExecutionLane;
	readonly executionId: string;
	readonly principal: SandboxPrincipal;
	readonly lease: SandboxAdmissionLease["Service"];
	readonly prepare: (identity: {
		readonly handle: string;
		readonly instance: string;
		readonly generation: number;
	}) => Effect.Effect<
		{
			readonly input: RunFrame["input"];
			readonly module: RunFrame["module"];
			readonly gate: SandboxHostCallGateRegistration;
			readonly finish: (done: DoneFrame) => Effect.Effect<A, TimeoutError | SandboxRunError>;
		},
		SandboxRunError,
		Scope.Scope
	>;
};
type RunFrame = typeof SidecarRunFrame.Type;
type DoneFrame = typeof SidecarDoneFrame.Type;
type Connection = Effect.Success<ReturnType<SandboxSidecarClient["Service"]["connect"]>>;
type Protection = Effect.Success<ReturnType<SandboxSidecarQuarantine["Service"]["open"]>>;

type LogicalRun = { cancelled: boolean; handle: string | undefined; ticket: string | undefined };

type ProcessKey = {
	readonly instance: string;
	readonly tier: typeof SidecarTier.Type;
	readonly trust: typeof SandboxTrust.Type;
};

type RecoveryRound = {
	changed: Deferred.Deferred<void>;
	readonly candidates: LogicalRun[];
	readonly complete: Deferred.Deferred<void>;
};
type RunResult = {
	readonly done: DoneFrame;
	readonly inline: ReadonlyArray<WorkflowReplayJournalEntry>;
	readonly pendingInline: ReadonlyArray<SandboxInlineProgress>;
};
type Generation = {
	closing: boolean;
	draining: boolean;
	lastActiveAt: number;
	readonly readyAt: number;
	readonly connection: Connection;
	readonly scope: Scope.Closeable;
	readonly runs: Map<string, ActiveRun>;
	readonly stopped: Deferred.Deferred<void>;
};

type Instance = {
	waiting: number;
	failures: number;
	nextStartAt: number;
	awaitingEpoch: boolean;
	readonly key: ProcessKey;
	current: undefined | Generation;
	healthyEpoch: string | undefined;
	recovery: undefined | RecoveryRound;
	readonly starts: Semaphore.Semaphore;
};

type ActiveRun = {
	sent: boolean;
	pending: number;
	invalid: boolean;
	extendedMs: number;
	completed: boolean;
	readonly scope: Scope.Scope;
	cancel: Effect.Effect<void>;
	readonly logical: LogicalRun;
	readonly writes: Semaphore.Semaphore;
	readonly gate: SandboxHostCallGateRegistration;
	readonly result: Deferred.Deferred<RunResult, SidecarGenerationError>;
};

export class SidecarRecoverySuspended extends Schema.TaggedError<
	SidecarRecoverySuspended,
	{ readonly brand: unique symbol }
>()("SidecarRecoverySuspended", { instance: Schema.String }) {}

export class SidecarGenerationError extends Schema.TaggedError<
	SidecarGenerationError,
	{ readonly brand: unique symbol }
>()("SidecarGenerationError", {
	eventId: Schema.String,
	generation: Schema.Int,
	instance: Schema.String,
	culprit: Schema.UndefinedOr(Schema.String),
	reason: Schema.Literals(["exit", "backstop", "shutdown", "transport"]),
}) {}

const resident = (key: ProcessKey) => isResidentInstance(key.instance);

const idle = (entry: Instance, generation: Generation) =>
	!resident(entry.key) &&
	!generation.closing &&
	!entry.awaitingEpoch &&
	entry.recovery === undefined &&
	generation.runs.size === 0 &&
	entry.waiting === 0;

const startupError = () =>
	new SandboxRunError({ kind: "infrastructure", message: "Sandbox sidecar startup failed" });

const unavailableRecovery = () =>
	new SandboxRunError({
		kind: "resource-unavailable",
		message: "Sandbox recovery protection unavailable",
	});

export class SandboxSidecarSupervisor extends Context.Service<SandboxSidecarSupervisor>()(
	"@ryot-io/sandbox/host/supervisor/SandboxSidecarSupervisor",
	{
		make: Effect.gen(function* () {
			const random = yield* SecureRandom.SecureRandom;
			const { slots } = (yield* SandboxHostConfig).plan;
			const isolateMemoryBytes = slots * (isolateBytes + SIDECAR_PROTOCOL_LIMITS.messageBytes.run);
			const hostCallScope = yield* SandboxHostCallScope;
			const client = yield* SandboxSidecarClient;
			const admission = yield* SandboxSidecarAdmission;
			const authority = yield* SandboxExecutionAuthority;
			const quarantine = yield* SandboxSidecarQuarantine;
			const recoveryStore = yield* SandboxRecoveryStore;
			const protections = new WeakMap<
				SandboxAdmissionLease["Service"],
				{
					readonly key: ProcessKey;
					readonly lane: ExecutionLane;
					readonly protection: Protection;
					readonly principal: SandboxPrincipal;
				}
			>();
			const parent = yield* Effect.scope;
			const instances = new Map<string, Instance>();
			let nextGeneration = 0;
			let poisoned = false;
			let shuttingDown = false;
			const executions = { totalExecutions: 0, activeExecutions: 0, maxActiveExecutions: 0 };
			const locate = Effect.fn("SandboxSidecarSupervisor.locate")(function* (
				principal: SandboxPrincipal,
			) {
				const trust = yield* authority.resolve(principal);
				const tier = selectSnapshotTier(principal.metadata.runtimeImports);
				if (Result.isFailure(tier)) {
					return yield* new SandboxRunError({
						kind: "missing-artifact",
						message: "Sandbox runtime imports do not match a snapshot",
					});
				}
				const identity = trust === "user" ? sandboxUserIsolationIdentity(principal) : undefined;
				if (identity === null) {
					return yield* new SandboxRunError({
						kind: "invalid-input",
						message: "Sandbox user execution has no owner",
					});
				}
				return {
					trust,
					tier: tier.success,
					instance: sandboxInstanceKey(tier.success, identity?.ownerId ?? null),
				} satisfies ProcessKey;
			});
			// A suspended run resumes only after its process proves stable, so that process is not idle
			// until then.
			const markHealthy = Effect.fnUntraced(function* (entry: Instance) {
				entry.healthyEpoch = yield* random.uuidV4();
				entry.awaitingEpoch = false;
			});
			const getInstance = Effect.fnUntraced(function* (key: ProcessKey) {
				const existing = instances.get(key.instance);
				if (existing !== undefined) {
					return existing;
				}
				const entry: Instance = {
					key,
					waiting: 0,
					failures: 0,
					nextStartAt: 0,
					current: undefined,
					recovery: undefined,
					awaitingEpoch: false,
					healthyEpoch: undefined,
					starts: yield* Semaphore.make(1),
				};
				instances.set(key.instance, entry);
				return entry;
			});
			const finishCandidate = (entry: Instance, logical: LogicalRun) => {
				const round = entry.recovery;
				if (round === undefined) {
					return;
				}
				const index = round.candidates.indexOf(logical);
				if (index < 0) {
					return;
				}
				round.candidates.splice(index, 1);
				const changed = round.changed;
				round.changed = Deferred.makeUnsafe<void>();
				if (round.candidates.length === 0) {
					entry.recovery = undefined;
					Deferred.doneUnsafe(round.complete, Effect.void);
				}
				Deferred.doneUnsafe(changed, Effect.void);
			};
			const closeGeneration = Effect.fnUntraced(function* (
				entry: Instance,
				generation: Generation,
				failure?: SidecarGenerationError,
			) {
				let terminalFailure = failure;
				if (generation.closing) {
					return yield* Deferred.await(generation.stopped);
				}
				generation.closing = true;
				const disposalAt = yield* Clock.currentTimeMillis;
				generation.draining = true;
				if (terminalFailure !== undefined && terminalFailure.reason !== "shutdown") {
					entry.healthyEpoch = undefined;
					const active = [...generation.runs.values()].filter(
						(run) => run.sent && !run.completed && !run.logical.cancelled,
					);
					if (
						terminalFailure.culprit === undefined &&
						entry.recovery !== undefined &&
						active.length === 1
					) {
						const candidate = active[0];
						if (candidate !== undefined && entry.recovery.candidates[0] === candidate.logical) {
							terminalFailure = new SidecarGenerationError({
								reason: terminalFailure.reason,
								eventId: terminalFailure.eventId,
								culprit: candidate.logical.handle,
								instance: terminalFailure.instance,
								generation: terminalFailure.generation,
							});
						}
					} else if (
						terminalFailure.culprit === undefined &&
						entry.recovery === undefined &&
						active.length > 0
					) {
						entry.recovery = {
							changed: Deferred.makeUnsafe<void>(),
							complete: Deferred.makeUnsafe<void>(),
							candidates: active
								.map((run) => run.logical)
								.sort((a, b) => compareCodeUnits(a.ticket ?? "", b.ticket ?? "")),
						};
					}
				}
				for (const run of generation.runs.values()) {
					yield* run.gate.close;
				}
				yield* generation.connection.close.pipe(
					Effect.tapError(() =>
						recordSandboxSidecarEvent({ ...entry.key, reason: "failed", event: "disposal" }).pipe(
							Effect.andThen(
								Effect.sync(() => {
									poisoned = true;
								}),
							),
						),
					),
					Effect.orDie,
				);
				yield* Scope.close(generation.scope, Exit.void);
				yield* recordSandboxSidecarEvent({
					...entry.key,
					event: "disposal",
					reason: "confirmed",
					durationMs: (yield* Clock.currentTimeMillis) - disposalAt,
				});
				yield* recordSandboxSidecarEvent({
					...entry.key,
					event: "released",
					reason: terminalFailure?.reason ?? "recycle",
				});
				if (entry.current === generation) {
					entry.current = undefined;
				}
				if (terminalFailure !== undefined) {
					const now = yield* Clock.currentTimeMillis;
					if (now - generation.readyAt >= SANDBOX_LIMITS.sidecar.stableMs) {
						entry.failures = 0;
					}
					entry.failures++;
					entry.nextStartAt =
						now + exponentialBackoffMs(entry.failures, SANDBOX_LIMITS.sidecar.restartBackoffMs);
					if (terminalFailure.reason !== "shutdown") {
						yield* recordSandboxSidecarEvent({
							...entry.key,
							event: "restart",
							reason: terminalFailure.reason,
							durationMs: entry.nextStartAt - now,
						});
					}
					for (const run of generation.runs.values()) {
						yield* Deferred.fail(run.result, terminalFailure);
					}
				}
				yield* Deferred.succeed(generation.stopped, undefined);
				return undefined;
			}, Effect.uninterruptible);
			const failureFor = (
				entry: Instance,
				generation: Generation,
				reason: SidecarGenerationError["reason"],
				culprit?: string,
			) =>
				Effect.map(
					random.uuidV4(),
					(eventId) =>
						new SidecarGenerationError({
							reason,
							culprit,
							eventId,
							instance: entry.key.instance,
							generation: generation.connection.generation,
						}),
				);
			const scheduleClose = (
				entry: Instance,
				generation: Generation,
				failure?: SidecarGenerationError,
			) =>
				closeGeneration(entry, generation, failure).pipe(
					Effect.andThen(() =>
						!shuttingDown && resident(entry.key)
							? ensure(entry).pipe(
									Effect.asVoid,
									Effect.catch(() =>
										Effect.logError("Resident sandbox sidecar replacement failed"),
									),
								)
							: Effect.void,
					),
					Effect.forkIn(parent),
					Effect.asVoid,
				);
			const receive = Effect.fnUntraced(function* (entry: Instance, generation: Generation) {
				while (!generation.closing) {
					const frame = yield* generation.connection.next;
					if (frame.type === "draining") {
						yield* recordSandboxSidecarEvent({
							...entry.key,
							event: "limit",
							reason: frame.reason,
						});
						generation.draining = true;
						if (generation.runs.size === 0) {
							yield* scheduleClose(entry, generation);
						}
						continue;
					}
					if (frame.type === "fatal") {
						yield* scheduleClose(
							entry,
							generation,
							yield* failureFor(
								entry,
								generation,
								"exit",
								generation.runs.has(frame.handle) ? frame.handle : undefined,
							),
						);
						return undefined;
					}
					if (frame.type === "ready" || frame.type === "part") {
						yield* scheduleClose(
							entry,
							generation,
							yield* failureFor(entry, generation, "transport"),
						);
						return undefined;
					}
					const run = generation.runs.get(frame.handle);
					if (run === undefined || (yield* Deferred.isDone(run.result))) {
						continue;
					}
					if (frame.type === "invalid") {
						run.invalid = true;
						yield* run.cancel.pipe(Effect.forkIn(run.scope));
						continue;
					}
					if (frame.type === "done") {
						if (frame.outcome.status === "limit") {
							yield* recordSandboxSidecarEvent({
								...entry.key,
								event: "limit",
								reason: frame.outcome.limit,
							});
						}
						run.completed = true;
						yield* generation.connection.retire(frame.handle);
						yield* Deferred.succeed(run.result, {
							done: frame,
							inline: yield* run.gate.inlineEntries,
							pendingInline: yield* run.gate.pendingEntries,
						});
						continue;
					}
					// An honest sidecar has at most four slotted calls and one blocking inline batch per run.
					if (run.pending > SANDBOX_LIMITS.bridge.concurrentHostCalls) {
						yield* recordSandboxSidecarHostCall({
							...entry.key,
							outcome: "failure",
							function: frame.name,
						});
						run.invalid = true;
						yield* run.cancel.pipe(Effect.forkIn(run.scope));
						continue;
					}
					run.pending++;
					let pending = true;
					const settle = Effect.sync(() => {
						if (pending) {
							pending = false;
							run.pending--;
						}
					});
					const deliver: SandboxHostResultDelivery = (reply, progress) =>
						run.writes
							.withPermits(1)(
								Effect.gen(function* () {
									const budget = yield* run.gate.scriptBudget;
									const elapsed = budget.settledMs - run.extendedMs;
									if (elapsed > 0) {
										yield* run.gate.extend(elapsed);
										run.extendedMs = budget.settledMs;
									}
									yield* settle;
									if (generation.closing || (yield* Deferred.isDone(run.result))) {
										progress.taken();
										return;
									}
									yield* generation.connection.send(reply, progress);
								}),
							)
							.pipe(
								Effect.onError(() => Effect.sync(progress.taken)),
								Effect.catchCause(() =>
									generation.closing
										? Effect.void
										: Effect.flatMap(failureFor(entry, generation, "transport"), (failure) =>
												scheduleClose(entry, generation, failure),
											),
								),
							);
					yield* hostCallScope.bound(run.gate.dispatch(frame, deliver)).pipe(
						Effect.onExit((exit) => {
							const result = Exit.isSuccess(exit) ? exit.value.result : undefined;
							const failed =
								result?.status === "failure" ||
								(result?.status === "success" &&
									typeof result.value === "object" &&
									result.value !== null &&
									"success" in result.value &&
									result.value["success"] === false);
							let outcome: "failure" | "success" | "interrupted";
							if (Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)) {
								outcome = "interrupted";
							} else if (Exit.isFailure(exit) || failed) {
								outcome = "failure";
							} else {
								outcome = "success";
							}
							return recordSandboxSidecarHostCall({ ...entry.key, outcome, function: frame.name });
						}),
						catchNonInterrupt(() =>
							generation.closing
								? Effect.void
								: Effect.flatMap(failureFor(entry, generation, "transport"), (failure) =>
										scheduleClose(entry, generation, failure),
									),
						),
						Effect.ensuring(settle),
						Effect.forkIn(run.scope),
					);
				}
				return undefined;
			});
			const ensure = Effect.fnUntraced(function* (
				entry: Instance,
				lease?: SandboxAdmissionLease["Service"],
			): Effect.fn.Return<Generation, SandboxRunError> {
				return yield* entry.starts.withPermits(1)(
					Effect.gen(function* () {
						if (shuttingDown || poisoned) {
							return yield* startupError();
						}
						const previous = entry.current;
						if (previous !== undefined && !previous.closing && !previous.draining) {
							return previous;
						}
						if (previous !== undefined) {
							if (previous.runs.size > 0 || previous.closing) {
								yield* Deferred.await(previous.stopped);
							} else {
								yield* closeGeneration(entry, previous);
							}
						}
						const now = yield* Clock.currentTimeMillis;
						if (entry.nextStartAt > now) {
							yield* Effect.sleep(entry.nextStartAt - now);
						}
						if (nextGeneration >= SIDECAR_GENERATION_MAX) {
							return yield* startupError();
						}
						const generationId = ++nextGeneration;
						const scope = yield* Scope.fork(parent);
						const started = yield* Effect.uninterruptibleMask((restore) =>
							Effect.gen(function* () {
								const attempt = yield* Effect.exit(
									restore(
										Effect.gen(function* () {
											yield* admission.reserveProcess(entry.key.instance, generationId, lease);
											const connection = yield* client.connect({
												threads: slots,
												tier: entry.key.tier,
												trust: entry.key.trust,
												generation: generationId,
												memoryBudget: isolateMemoryBytes,
												maxActive: Math.min(slots, navigator.hardwareConcurrency),
												maxRss: Math.min(
													SANDBOX_LIMITS.sidecar.rssCeilingBytes,
													SANDBOX_LIMITS.sidecar.rssOverheadBytes + isolateMemoryBytes,
												),
											});
											const ready = yield* connection.next.pipe(
												Effect.timeout(SANDBOX_LIMITS.sidecar.startupMs),
											);
											if (
												ready.type !== "ready" ||
												ready.generation !== generationId ||
												ready.heapHeadroomBytes > SANDBOX_LIMITS.sidecar.heapHeadroomBytes
											) {
												return yield* startupError();
											}
											if (ready.seccompOnly) {
												yield* Effect.logWarning(
													"Landlock is unavailable. The sandbox is running with seccomp alone and has one fewer layer of isolation.",
												);
											}
											const readyAt = yield* Clock.currentTimeMillis;
											const generation: Generation = {
												scope,
												readyAt,
												connection,
												closing: false,
												draining: false,
												lastActiveAt: readyAt,
												runs: new Map<string, ActiveRun>(),
												stopped: yield* Deferred.make<void>(),
											};
											return generation;
										}).pipe(Scope.provide(scope)),
									),
								);
								if (Exit.isFailure(attempt)) {
									yield* Scope.close(scope, Exit.void);
									if (!Cause.hasInterrupts(attempt.cause)) {
										const failedAt = yield* Clock.currentTimeMillis;
										entry.failures++;
										entry.nextStartAt =
											failedAt +
											exponentialBackoffMs(entry.failures, SANDBOX_LIMITS.sidecar.restartBackoffMs);
										yield* Effect.logWarning("Sandbox sidecar start failed", attempt.cause);
										yield* recordSandboxSidecarEvent({
											...entry.key,
											event: "restart",
											reason: "startup",
											durationMs: entry.nextStartAt - failedAt,
										});
									}
								}
								return attempt;
							}),
						);
						if (Exit.isFailure(started)) {
							return yield* Effect.failCause(Cause.map(started.cause, startupError));
						}
						const generation = started.value;
						entry.current = generation;
						yield* recordSandboxSidecarEvent({ ...entry.key, event: "ready", reason: "ready" });
						yield* receive(entry, generation).pipe(
							Effect.catch(() =>
								Effect.flatMap(
									generation.draining && generation.runs.size === 0
										? Effect.undefined
										: failureFor(entry, generation, "transport"),
									(failure) => scheduleClose(entry, generation, failure),
								),
							),
							Effect.forkIn(scope),
						);
						yield* Effect.gen(function* () {
							for (;;) {
								yield* Effect.sleep(SANDBOX_LIMITS.sidecar.monitorIntervalMs);
								if (generation.closing) {
									return;
								}
								const clockNow = yield* Clock.currentTimeMillis;
								if (
									clockNow - generation.readyAt >= SANDBOX_LIMITS.sidecar.stableMs &&
									entry.healthyEpoch === undefined
								) {
									yield* markHealthy(entry);
								}
								if (
									idle(entry, generation) &&
									clockNow - generation.lastActiveAt >= SANDBOX_LIMITS.sidecar.idleMs
								) {
									yield* scheduleClose(entry, generation);
									return;
								}
							}
						}).pipe(Effect.forkIn(scope));
						return generation;
					}),
				);
			});
			const attempt = Effect.fn("SandboxSidecarSupervisor.attempt")(function* <A>(
				options: SandboxSidecarRun<A>,
				key: ProcessKey,
				entry: Instance,
				logical: LogicalRun,
			) {
				entry.waiting++;
				return yield* Effect.scoped(
					Effect.gen(function* () {
						const scope = yield* Effect.scope;
						const generation = yield* ensure(entry, options.lease);
						yield* options.lease.enter({
							lane: options.lane,
							instance: key.instance,
							generation: generation.connection.generation,
						});
						const handle = (yield* random.uuidV4()).replaceAll("-", "");
						logical.handle = handle;
						const lane = sidecarLane(options.lane);
						logical.ticket ??= handle;
						const prepared = yield* options.prepare({
							handle,
							instance: key.instance,
							generation: generation.connection.generation,
						});
						const active: ActiveRun = {
							scope,
							logical,
							pending: 0,
							sent: false,
							extendedMs: 0,
							invalid: false,
							completed: false,
							cancel: Effect.void,
							gate: prepared.gate,
							writes: yield* Semaphore.make(1),
							result: yield* Deferred.make<RunResult, SidecarGenerationError>(),
						};
						const cancel = Effect.gen(function* () {
							if (!active.sent || (yield* Deferred.isDone(active.result))) {
								return undefined;
							}
							if (!generation.closing) {
								yield* generation.connection
									.send({
										handle,
										seq: 0,
										type: "cancel",
										generation: generation.connection.generation,
									})
									.pipe(Effect.ignore);
							}
							const disposed = yield* Deferred.await(active.result).pipe(
								Effect.as(true),
								Effect.orElseSucceed(() => true),
								Effect.timeoutOrElse({
									orElse: () => Effect.succeed(false),
									duration: SANDBOX_LIMITS.sidecar.disposalMs,
								}),
							);
							if (!disposed) {
								yield* closeGeneration(
									entry,
									generation,
									yield* failureFor(entry, generation, "backstop"),
								);
							}
							return undefined;
						});
						active.cancel = cancel;
						yield* Effect.addFinalizer(() =>
							cancel.pipe(
								Effect.andThen(
									Effect.gen(function* () {
										yield* prepared.gate.close;
										yield* generation.connection.retire(handle);
										generation.runs.delete(handle);
										generation.lastActiveAt = yield* Clock.currentTimeMillis;
										if (generation.draining && generation.runs.size === 0 && !generation.closing) {
											yield* scheduleClose(entry, generation);
										}
									}),
								),
								Effect.ensuring(
									Effect.sync(() => {
										if (active.sent) {
											executions.activeExecutions--;
										}
									}),
								),
							),
						);
						yield* Effect.uninterruptible(
							Effect.gen(function* () {
								if (generation.closing || generation.draining || entry.current !== generation) {
									return yield* startupError();
								}
								yield* generation.connection
									.register(handle, lane)
									.pipe(Effect.mapError(startupError));
								generation.runs.set(handle, active);
								const budget = yield* prepared.gate.scriptBudget;
								active.sent = true;
								executions.totalExecutions++;
								executions.activeExecutions++;
								executions.maxActiveExecutions = Math.max(
									executions.maxActiveExecutions,
									executions.activeExecutions,
								);
								yield* generation.connection
									.send({
										lane,
										handle,
										seq: 0,
										type: "run",
										tier: key.tier,
										input: prepared.input,
										module: prepared.module,
										generation: generation.connection.generation,
										limits: {
											...SANDBOX_LIMITS.isolate,
											deadlineMs: Math.max(1, Math.ceil(budget.remainingMs)),
										},
									})
									.pipe(
										Effect.catch(() =>
											Effect.flatMap(failureFor(entry, generation, "transport"), (failure) =>
												closeGeneration(entry, generation, failure),
											),
										),
									);
								return undefined;
							}),
						);
						const startedAt = yield* Clock.currentTimeMillis;
						yield* Effect.gen(function* () {
							while (!(yield* Deferred.isDone(active.result))) {
								const budget = yield* prepared.gate.scriptBudget;
								const absolute =
									SANDBOX_LIMITS.sidecar.absoluteMs -
									((yield* Clock.currentTimeMillis) - startedAt);
								if (budget.remainingMs <= 0 || absolute <= 0) {
									return yield* cancel;
								}
								yield* Effect.sleep(Math.min(budget.remainingMs, absolute));
							}
							return undefined;
						}).pipe(Effect.forkScoped);
						const result = yield* Deferred.await(active.result).pipe(
							Effect.onInterrupt(() =>
								Effect.sync(() => {
									logical.cancelled = true;
								}),
							),
						);
						const usage = {
							...result.done.usage,
							tier: key.tier,
							trust: key.trust,
							lane: options.lane,
							outcome: result.done.outcome.status,
							kind: sandboxMetricKind(options.principal),
						};
						yield* recordSandboxExecutionUsage(usage);
						yield* Effect.annotateCurrentSpan({
							kind: usage.kind,
							trust: usage.trust,
							snapshot: usage.tier,
							outcome: usage.outcome,
							peakHeapBytes: usage.heapBytes,
							scriptId: options.principal.scriptId,
							peakExternalBytes: usage.externalBytes,
						});
						if (active.invalid) {
							return yield* new SandboxRunError({
								kind: "infrastructure",
								message: "Sandbox sidecar returned an invalid execution payload",
							});
						}
						const finished = yield* prepared.finish(result.done);
						yield* prepared.gate.close;
						return { ...result, finished };
					}),
				).pipe(
					Effect.ensuring(
						Effect.sync(() => {
							entry.waiting--;
						}),
					),
				);
			});
			const reserve = Effect.fn("SandboxSidecarSupervisor.reserve")(function* (
				principal: SandboxPrincipal,
				lane: ExecutionLane,
			) {
				const key = yield* locate(principal);
				const protection = yield* quarantine
					.open(principal, key.trust)
					.pipe(
						Effect.tapError(() =>
							recordSandboxSidecarEvent({ ...key, reason: "rejected", event: "quarantine" }),
						),
					);
				if (protection.probation) {
					yield* recordSandboxSidecarEvent({ ...key, reason: "opened", event: "probation" });
				}
				// Open pages refetch computed queries whenever background work changes their data.
				const attended = lane === "interactive" && principal.metadata.kind !== "query";
				const reservation = admission.reserveRun(key.instance, lane, attended);
				const lease = yield* protection.probation
					? reservation.pipe(
							Effect.timeoutOrElse({
								duration: SANDBOX_LIMITS.sidecar.probationAdmissionMs,
								orElse: () =>
									Effect.fail(
										new SandboxRunError({
											kind: "resource-unavailable",
											message: "Sandbox probation could not obtain admission",
										}),
									),
							}),
						)
					: reservation;
				protections.set(lease, { key, lane, principal, protection });
				return lease;
			});

			const run = Effect.fn("SandboxSidecarSupervisor.run")(function* <A>(
				options: SandboxSidecarRun<A>,
			) {
				const protectedLease = protections.get(options.lease);
				if (
					protectedLease === undefined ||
					protectedLease.lane !== options.lane ||
					!jsonValueEquals(protectedLease.principal, options.principal)
				) {
					return yield* new SandboxRunError({
						kind: "invalid-input",
						message: "Sandbox admission does not match its principal",
					});
				}
				const key = protectedLease.key;
				const entry = yield* getInstance(key);
				const logical: LogicalRun = { cancelled: false, handle: undefined, ticket: undefined };
				const recovery = {
					instance: key.instance,
					pinHash: options.pinHash,
					executionId: options.executionId,
				};
				return yield* Effect.scoped(
					Effect.gen(function* () {
						yield* Effect.addFinalizer(() => Effect.sync(() => finishCandidate(entry, logical)));
						let state = yield* recoveryStore
							.read(recovery)
							.pipe(Effect.mapError(unavailableRecovery));
						if (state.suspended) {
							if (entry.healthyEpoch === undefined) {
								entry.awaitingEpoch = true;
								yield* ensure(entry, options.lease);
								return yield* new SidecarRecoverySuspended({ instance: key.instance });
							}
							state = yield* recoveryStore
								.resume(recovery, entry.healthyEpoch)
								.pipe(Effect.mapError(unavailableRecovery));
							if (state.suspended) {
								return yield* new SidecarRecoverySuspended({ instance: key.instance });
							}
						}
						for (;;) {
							while (entry.recovery !== undefined && entry.recovery.candidates[0] !== logical) {
								const round = entry.recovery;
								yield* Deferred.await(
									round.candidates.includes(logical) ? round.changed : round.complete,
								);
							}
							const probing = entry.recovery?.candidates[0] === logical;
							const result = yield* Effect.result(attempt(options, key, entry, logical));
							if (probing) {
								yield* recordSandboxSidecarEvent({
									...key,
									event: "probe",
									reason: Result.isSuccess(result) ? "survived" : "failed",
								});
							}
							if (Result.isSuccess(result)) {
								if (result.success.done.outcome.status === "completed") {
									yield* markHealthy(entry);
								}
								yield* protectedLease.protection.survived;
								// Only a recorded collateral failure stores recovery state for the caller to clear.
								return { ...result.success, recovery: state.recoveries > 0 ? recovery : undefined };
							}
							const failure = result.failure;
							if (!(failure instanceof SidecarGenerationError)) {
								return yield* failure;
							}
							if (failure.reason === "shutdown") {
								return yield* startupError();
							}
							if (failure.culprit !== undefined && failure.culprit === logical.handle) {
								yield* protectedLease.protection.recordCrash;
								return yield* new SandboxRunError({
									kind: "script-failure",
									message: "Sandbox execution caused a native sidecar failure",
								});
							}
							state = yield* recoveryStore
								.collateral(recovery, failure.eventId)
								.pipe(Effect.mapError(unavailableRecovery));
							yield* recordSandboxSidecarEvent({
								...key,
								event: "collateral",
								reason: state.suspended ? "suspended" : "retry",
							});
							if (state.suspended) {
								return yield* new SidecarRecoverySuspended({ instance: key.instance });
							}
						}
					}),
				);
			});
			yield* ensure(
				yield* getInstance({ tier: "core", trust: "system", instance: residentInstance }),
			);
			yield* Effect.addFinalizer(() =>
				Effect.gen(function* () {
					shuttingDown = true;
					for (const entry of instances.values()) {
						if (entry.current !== undefined) {
							yield* closeGeneration(
								entry,
								entry.current,
								yield* failureFor(entry, entry.current, "shutdown"),
							);
						}
					}
				}),
			);
			const completeRecovery = Effect.fn("SandboxSidecarSupervisor.completeRecovery")(function* (
				identity: SandboxRecoveryIdentity,
			) {
				yield* recoveryStore.clear(identity).pipe(Effect.mapError(unavailableRecovery));
			});
			const sample = Effect.gen(function* () {
				yield* recordSandboxActiveExecutions(executions.activeExecutions);
				yield* recordSandboxAdmission(admission.snapshot());
				const now = yield* Clock.currentTimeMillis;
				const gauges = new Map<
					string,
					{
						runs: number;
						hostCalls: number;
						backoffMs: number;
						readonly tier: typeof SidecarTier.Type;
						readonly trust: typeof SandboxTrust.Type;
					}
				>();
				for (const trust of SandboxTrust.literals) {
					for (const tier of SidecarTier.literals) {
						gauges.set(`${trust}/${tier}`, { tier, trust, runs: 0, hostCalls: 0, backoffMs: 0 });
					}
				}
				for (const entry of instances.values()) {
					const gauge = gauges.get(`${entry.key.trust}/${entry.key.tier}`);
					if (gauge === undefined) {
						continue;
					}
					gauge.backoffMs = Math.max(gauge.backoffMs, entry.nextStartAt - now);
					for (const activeRun of entry.current?.runs.values() ?? []) {
						gauge.runs++;
						gauge.hostCalls += activeRun.pending;
					}
				}
				yield* Effect.forEach(gauges.values(), recordSandboxSidecarGauges, { discard: true });
			});
			const reclaim = Effect.gen(function* () {
				let oldest: undefined | { readonly entry: Instance; readonly generation: Generation };
				for (const entry of instances.values()) {
					const generation = entry.current;
					if (
						generation !== undefined &&
						idle(entry, generation) &&
						!admission.leased(entry.key.instance) &&
						(oldest === undefined || generation.lastActiveAt < oldest.generation.lastActiveAt)
					) {
						oldest = { entry, generation };
					}
				}
				if (oldest !== undefined) {
					yield* closeGeneration(oldest.entry, oldest.generation);
				}
			});
			yield* Effect.forever(admission.pressure.pipe(Effect.andThen(reclaim))).pipe(
				Effect.forkIn(parent),
			);
			yield* sample.pipe(
				Effect.repeat({ schedule: Schedule.spaced(SANDBOX_LIMITS.sidecar.monitorIntervalMs) }),
				Effect.forkIn(parent),
			);
			return { run, locate, reserve, completeRecovery, snapshot: () => ({ ...executions }) };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(SandboxSidecarClient.layer),
		Layer.provideMerge(SandboxSidecarAdmission.layer),
		Layer.provide(SandboxSidecarQuarantine.layer),
		Layer.provide(SandboxRecoveryStore.layer),
	);
}
