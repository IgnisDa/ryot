import { expect } from "bun:test";

import { SandboxRunError } from "@ryot-io/contract/errors";
import type { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it, layer } from "@voila.dev/effect-bun-test";
import { Deferred, Effect, Exit, Fiber, Option, Result, Scope } from "effect";
import { TestClock } from "effect/testing";

import { MiB, SANDBOX_LIMITS } from "../protocol/limits";
import { SandboxSidecarAdmission } from "./admission";
import { idleBytes, makeSandboxAdmission, sandboxAdmissionLayer } from "./gate.test-support";
import { planSlots } from "./memory-plan";

const admissionLayer = sandboxAdmissionLayer(900);
const acquireScope = Effect.acquireRelease(Scope.make(), (scope) => Scope.close(scope, Exit.void));
const GiB = 1024 * MiB;
const idleSnapshot = {
	runs: 0,
	waiting: 0,
	processes: 0,
	background: 0,
	reservations: 0,
	bytes: idleBytes,
};
const admitted = (
	admission: SandboxSidecarAdmission["Service"],
	instance: string,
	lane: ExecutionLane,
) =>
	Effect.gen(function* () {
		const done = yield* Deferred.make<void>();
		const release = yield* Deferred.make<void>();
		const fiber = yield* Effect.scoped(
			admission
				.reserveRun(instance, lane)
				.pipe(
					Effect.andThen(Deferred.succeed(done, undefined)),
					Effect.andThen(Deferred.await(release)),
				),
		).pipe(Effect.forkScoped({ startImmediately: true }));
		return {
			fiber,
			done: Deferred.isDone(done),
			release: Deferred.succeed(release, undefined).pipe(Effect.andThen(Fiber.join(fiber))),
		};
	});

layer(admissionLayer)((test) => {
	test.effect(
		"lazy process waiters cannot consume the bytes needed for the admitted replay to start",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const firstScope = yield* acquireScope;
					const processScope = yield* acquireScope;
					const admission = yield* SandboxSidecarAdmission;
					const first = yield* admission
						.reserveRun("user/full", "interactive")
						.pipe(Scope.provide(firstScope));
					const secondEntered = yield* Deferred.make<void>();
					const releaseSecond = yield* Deferred.make<void>();
					const second = yield* Effect.scoped(
						Effect.gen(function* () {
							const lease = yield* admission.reserveRun("user/full", "interactive");
							yield* lease.enter({ generation: 1, lane: "interactive", instance: "user/full" });
							yield* Deferred.succeed(secondEntered, undefined);
							yield* Deferred.await(releaseSecond);
						}),
					).pipe(Effect.forkScoped({ startImmediately: true }));
					expect(yield* Deferred.isDone(secondEntered)).toBe(false);
					yield* admission.reserveProcess("user/full", 1, first).pipe(Scope.provide(processScope));
					yield* first.enter({ generation: 1, lane: "interactive", instance: "user/full" });
					expect(admission.snapshot().runs).toBe(1);
					yield* Scope.close(firstScope, Exit.void);
					yield* Deferred.await(secondEntered);
					expect(admission.snapshot().runs).toBe(1);
					expect(admission.snapshot().bytes).toBeLessThanOrEqual(admission.snapshot().capacity);
					yield* Deferred.succeed(releaseSecond, undefined);
					yield* Fiber.join(second);
					expect(admission.snapshot().runs).toBe(0);
					yield* Scope.close(processScope, Exit.void);
					expect(admission.snapshot().bytes).toBe(idleBytes);
				}),
			),
		testTimeout,
	);
	test.effect(
		"queues waiters up to its bound, then fails resource-unavailable and refunds interrupted waiters",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const admission = yield* SandboxSidecarAdmission;
					const first = yield* acquireScope;
					yield* admission.reserveRun("system/core", "interactive").pipe(Scope.provide(first));
					const entered = yield* Deferred.make<void>();
					const firstWaiter = yield* Effect.scoped(
						admission
							.reserveRun("system/core", "interactive")
							.pipe(Effect.tap(() => Deferred.succeed(entered, undefined))),
					).pipe(Effect.forkScoped({ startImmediately: true }));
					const waiters = yield* Effect.forEach(
						Array.from({ length: SANDBOX_LIMITS.admission.waitingRuns - 1 }),
						() =>
							Effect.scoped(admission.reserveRun("system/core", "interactive")).pipe(
								Effect.forkScoped({ startImmediately: true }),
							),
					);
					yield* Effect.yieldNow;
					expect(admission.snapshot().waiting).toBe(SANDBOX_LIMITS.admission.waitingRuns);
					expect(yield* Deferred.isDone(entered)).toBe(false);
					const full = yield* Effect.flip(admission.reserveRun("system/core", "interactive"));
					expect(full).toBeInstanceOf(SandboxRunError);
					expect(full.kind).toBe("resource-unavailable");
					yield* Effect.forEach(waiters, Fiber.interrupt);
					expect(admission.snapshot().waiting).toBe(1);
					yield* Scope.close(first, Exit.void);
					yield* Deferred.await(entered);
					yield* Fiber.join(firstWaiter);
					expect(admission.snapshot()).toMatchObject({
						waiting: 0,
						reservations: 0,
						bytes: idleBytes,
					});
				}),
			),
		testTimeout,
	);
	test.effect(
		"rejects duplicate starts, foreign generations and closed leases without counter underflow",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const admission = yield* SandboxSidecarAdmission;
					const prefixScope = yield* acquireScope;
					const processScope = yield* acquireScope;
					const lease = yield* admission
						.reserveRun("system/core", "background")
						.pipe(Scope.provide(prefixScope));
					yield* admission.reserveProcess("system/core", 4).pipe(Scope.provide(processScope));
					const duplicate = yield* Effect.flip(admission.reserveProcess("system/core", 5));
					expect(duplicate).toBeInstanceOf(SandboxRunError);
					const foreign = yield* Effect.flip(
						lease.enter({ generation: 3, lane: "background", instance: "system/core" }),
					);
					expect(foreign.kind).toBe("resource-unavailable");
					expect(admission.snapshot().runs).toBe(0);
					yield* lease.enter({ generation: 4, lane: "background", instance: "system/core" });
					const repeated = yield* Effect.flip(
						lease.enter({ generation: 4, lane: "background", instance: "system/core" }),
					);
					expect(repeated).toBeInstanceOf(SandboxRunError);
					yield* Scope.close(prefixScope, Exit.void);
					const closed = yield* Effect.flip(
						lease.enter({ generation: 4, lane: "background", instance: "system/core" }),
					);
					expect(closed).toBeInstanceOf(SandboxRunError);
					yield* Scope.close(processScope, Exit.void);
					expect(admission.snapshot().bytes).toBe(idleBytes);
					expect(admission.snapshot().runs).toBe(0);
				}),
			),
		testTimeout,
	);
	test.effect(
		"counts frames, startups, and buffers in memory admission",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const measured = yield* SandboxSidecarAdmission;
					const idle = measured.snapshot().bytes;
					expect(idle).toBe(idleBytes);
					const measureScope = yield* acquireScope;
					yield* measured
						.reserveRun("system/core", "interactive")
						.pipe(Scope.provide(measureScope));
					const runBytes = measured.snapshot().bytes - idle;
					expect(runBytes).toBe(208 * MiB);
					yield* Scope.close(measureScope, Exit.void);

					const tight = yield* makeSandboxAdmission(1024);
					const leaseScope = yield* acquireScope;
					const processScope = yield* acquireScope;
					const lazy = yield* tight
						.reserveRun("user/data", "interactive")
						.pipe(Scope.provide(leaseScope));
					expect(tight.snapshot().bytes).toBe(idle + 128 * MiB + runBytes);
					yield* tight.reserveProcess("user/data", 1, lazy).pipe(Scope.provide(processScope));
					yield* lazy.enter({ generation: 1, lane: "interactive", instance: "user/data" });
					expect(tight.snapshot()).toMatchObject({
						runs: 1,
						processes: 1,
						bytes: idle + 128 * MiB + runBytes,
					});

					const secondAdmitted = yield* Deferred.make<void>();
					const second = yield* Effect.scoped(
						tight
							.reserveRun("user/full", "interactive")
							.pipe(Effect.andThen(Deferred.succeed(secondAdmitted, undefined))),
					).pipe(Effect.forkScoped({ startImmediately: true }));
					yield* Effect.yieldNow;
					expect(yield* Deferred.isDone(secondAdmitted)).toBe(false);
					yield* Scope.close(leaseScope, Exit.void);
					yield* Deferred.await(secondAdmitted);
					yield* Fiber.join(second);
					expect(tight.snapshot()).toMatchObject({ runs: 0, bytes: idle + 128 * MiB });

					const warmScope = yield* acquireScope;
					const warmProcessScope = yield* acquireScope;
					const warm = yield* tight
						.reserveRun("user/full", "interactive")
						.pipe(Scope.provide(warmScope));
					yield* tight.reserveProcess("user/full", 2, warm).pipe(Scope.provide(warmProcessScope));
					yield* Scope.close(warmScope, Exit.void);
					expect(tight.snapshot()).toMatchObject({ processes: 2, bytes: idle + 256 * MiB });
					const thirdAdmitted = yield* Deferred.make<void>();
					const third = yield* Effect.scoped(
						tight
							.reserveRun("user/other/core", "interactive")
							.pipe(Effect.andThen(Deferred.succeed(thirdAdmitted, undefined))),
					).pipe(Effect.forkScoped({ startImmediately: true }));
					yield* Effect.yieldNow;
					expect(yield* Deferred.isDone(thirdAdmitted)).toBe(false);
					yield* Scope.close(processScope, Exit.void);
					yield* Deferred.await(thirdAdmitted);
					yield* Fiber.join(third);
					yield* Scope.close(warmProcessScope, Exit.void);
					expect(tight.snapshot()).toMatchObject({ runs: 0, bytes: idle, processes: 0 });
				}),
			),
		testTimeout,
	);
});

const plannedSlots = (budget: Option.Option<number>, visibleMemoryBytes: number) =>
	Result.map(
		planSlots({
			visibleMemoryBytes,
			budgetBytes: Option.map(budget, (mebibytes) => mebibytes * MiB),
		}),
		({ slots, backgroundLimit }) => ({ slots, backgroundLimit }),
	);
const planRefusal = (budget: Option.Option<number>, visibleMemoryBytes: number) =>
	Result.match(plannedSlots(budget, visibleMemoryBytes), {
		onSuccess: () => "planned",
		onFailure: (refusal) => refusal.message,
	});
const closeTwice = (scope: Scope.Closeable) =>
	Scope.close(scope, Exit.void).pipe(Effect.andThen(Scope.close(scope, Exit.void)));

it("plans slots from the memory budget", () => {
	expect(
		[1.5, 1.875, 2, 2.5, 3, 8].map((gibibytes) => plannedSlots(Option.none(), gibibytes * GiB)),
	).toEqual([
		Result.succeed({ slots: 1, backgroundLimit: 1 }),
		Result.succeed({ slots: 2, backgroundLimit: 1 }),
		Result.succeed({ slots: 2, backgroundLimit: 1 }),
		Result.succeed({ slots: 3, backgroundLimit: 2 }),
		Result.succeed({ slots: 4, backgroundLimit: 3 }),
		Result.succeed({ slots: 4, backgroundLimit: 3 }),
	]);
	expect([652, 955, 956, 3264].map((budget) => plannedSlots(Option.some(budget), 8 * GiB))).toEqual(
		[
			Result.succeed({ slots: 1, backgroundLimit: 1 }),
			Result.succeed({ slots: 1, backgroundLimit: 1 }),
			Result.succeed({ slots: 2, backgroundLimit: 1 }),
			Result.succeed({ slots: 10, backgroundLimit: 9 }),
		],
	);
	expect(planRefusal(Option.some(651), 8 * GiB)).toBe(
		"Sandbox memory budget cannot fit the reserved processes and one slot",
	);
	expect(planRefusal(Option.none(), 1.25 * GiB)).toBe(
		"Sandbox memory budget cannot fit the reserved processes and one slot",
	);
	expect(planRefusal(Option.some(2049), 4 * GiB)).toBe(
		"Sandbox memory budget exceeds half the effective host memory",
	);
	for (const effectiveMemory of [0, -1, Number.NaN, Number.MAX_SAFE_INTEGER + 2, 1.5]) {
		expect(planRefusal(Option.none(), effectiveMemory)).toBe(
			"Sandbox effective host memory is unavailable",
		);
	}
});

it.effect(
	"serves interactive waiters first and keeps background runs within their limit",
	() =>
		Effect.scoped(
			Effect.gen(function* () {
				const admission = yield* makeSandboxAdmission(1024);
				const interactive = yield* admitted(admission, "system/core", "interactive");
				const background = yield* admitted(admission, "user/core", "background");
				expect(admission.snapshot()).toMatchObject({ background: 1, reservations: 2 });

				const queuedBackground = yield* admitted(admission, "user/core", "background");
				const queuedInteractive = yield* admitted(admission, "system/core", "interactive");
				expect(admission.snapshot().waiting).toBe(2);
				yield* interactive.release;
				expect(yield* queuedInteractive.done).toBe(true);
				expect(yield* queuedBackground.done).toBe(false);

				yield* queuedInteractive.release;
				expect(admission.snapshot()).toMatchObject({ waiting: 1, background: 1, reservations: 1 });
				expect(yield* queuedBackground.done).toBe(false);
				const free = yield* admitted(admission, "system/core", "interactive");
				expect(yield* free.done).toBe(true);

				yield* background.release;
				expect(yield* queuedBackground.done).toBe(true);
				yield* free.release;
				yield* queuedBackground.release;
				expect(admission.snapshot()).toMatchObject(idleSnapshot);
			}),
		),
	testTimeout,
);

it.effect(
	"keeps background work to one slot until 30 seconds after a person's last run",
	() =>
		Effect.scoped(
			Effect.gen(function* () {
				const admission = yield* makeSandboxAdmission(1536);
				const background = admitted(admission, "system/core", "background");
				const [first, second, third] = [yield* background, yield* background, yield* background];
				yield* background;
				expect(admission.snapshot()).toMatchObject({ waiting: 1, background: 3 });
				yield* Effect.scoped(admission.reserveRun("system/core", "interactive", false));
				yield* first.release;
				expect(admission.snapshot()).toMatchObject({ waiting: 0, background: 3 });

				const person = yield* admitted(admission, "system/core", "interactive");
				const next = yield* admitted(admission, "system/core", "background");
				yield* TestClock.adjust("1 minute");
				yield* second.release;
				yield* third.release;
				expect(yield* next.done).toBe(false);
				yield* person.release;
				yield* TestClock.adjust("29 seconds");
				expect(yield* next.done).toBe(false);
				yield* TestClock.adjust("1 second");
				expect(yield* next.done).toBe(true);
			}),
		),
	testTimeout,
);

it.effect(
	"admits background work on one slot and queues an action behind it",
	() =>
		Effect.scoped(
			Effect.gen(function* () {
				const admission = yield* makeSandboxAdmission(900);
				const background = yield* admitted(admission, "system/core", "background");
				expect(yield* background.done).toBe(true);
				const queuedBackground = yield* admitted(admission, "user/core", "background");
				const action = yield* admitted(admission, "user/core", "interactive");
				expect(admission.snapshot()).toMatchObject({ waiting: 2, reservations: 1 });

				yield* background.release;
				expect(yield* action.done).toBe(true);
				expect(yield* queuedBackground.done).toBe(false);
				yield* action.release;
				yield* queuedBackground.release;
				expect(admission.snapshot()).toMatchObject(idleSnapshot);
			}),
		),
	testTimeout,
);

it.effect(
	"serves a background waiter ahead of interactive waiters once background has waited 30 seconds",
	() =>
		Effect.scoped(
			Effect.gen(function* () {
				const admission = yield* makeSandboxAdmission(900);
				const holder = yield* admitted(admission, "system/core", "interactive");
				const background = yield* admitted(admission, "user/core", "background");
				const next = yield* admitted(admission, "user/core", "background");
				yield* TestClock.adjust("29 seconds");
				const early = yield* admitted(admission, "system/core", "interactive");
				yield* holder.release;
				expect(yield* early.done).toBe(true);
				expect(yield* background.done).toBe(false);

				yield* TestClock.adjust("1 second");
				const late = yield* admitted(admission, "system/core", "interactive");
				yield* early.release;
				expect(yield* background.done).toBe(true);
				expect(yield* late.done).toBe(false);

				const later = yield* admitted(admission, "system/core", "interactive");
				yield* background.release;
				expect(yield* late.done).toBe(true);
				yield* TestClock.adjust("29 seconds");
				yield* late.release;
				expect(yield* later.done).toBe(true);
				expect(yield* next.done).toBe(false);

				yield* TestClock.adjust("1 second");
				const last = yield* admitted(admission, "system/core", "interactive");
				yield* later.release;
				expect(yield* next.done).toBe(true);
				expect(yield* last.done).toBe(false);
				yield* next.release;
				yield* last.release;
				expect(admission.snapshot()).toMatchObject(idleSnapshot);
			}),
		),
	testTimeout,
);

it.effect(
	"serves requested waiters between the other lanes, inside the background limit, while the backlog still gets its turn",
	() =>
		Effect.scoped(
			Effect.gen(function* () {
				const admission = yield* makeSandboxAdmission(1024);
				const running = yield* admitted(admission, "user/core", "background");
				const background = yield* admitted(admission, "user/core", "background");
				const requested = yield* admitted(admission, "user/core", "requested");
				expect(admission.snapshot()).toMatchObject({ waiting: 2, background: 1, reservations: 1 });
				yield* running.release;
				expect(yield* requested.done).toBe(true);
				expect(yield* background.done).toBe(false);

				const action = yield* admitted(admission, "system/core", "interactive");
				expect(yield* action.done).toBe(true);
				yield* action.release;

				const next = yield* admitted(admission, "user/core", "requested");
				yield* TestClock.adjust("30 seconds");
				yield* requested.release;
				expect(yield* background.done).toBe(true);
				expect(yield* next.done).toBe(false);
				yield* background.release;
				expect(yield* next.done).toBe(true);
				yield* next.release;
				expect(admission.snapshot()).toMatchObject(idleSnapshot);
			}),
		),
	testTimeout,
);

it.effect(
	"keeps an overdue background waiter within the background limit",
	() =>
		Effect.scoped(
			Effect.gen(function* () {
				const admission = yield* makeSandboxAdmission(1024);
				const background = yield* admitted(admission, "user/core", "background");
				const holder = yield* admitted(admission, "system/core", "interactive");
				const overdue = yield* admitted(admission, "user/core", "background");
				yield* TestClock.adjust("1 minute");
				const action = yield* admitted(admission, "system/core", "interactive");
				yield* holder.release;
				expect(yield* action.done).toBe(true);
				expect(yield* overdue.done).toBe(false);
				expect(admission.snapshot()).toMatchObject({ background: 1, reservations: 2 });

				yield* background.release;
				expect(yield* overdue.done).toBe(true);
				yield* action.release;
				yield* overdue.release;
				expect(admission.snapshot()).toMatchObject(idleSnapshot);
			}),
		),
	testTimeout,
);

it.effect(
	"lets a queued run's process be reclaimed until the run holds a slot",
	() =>
		Effect.scoped(
			Effect.gen(function* () {
				const admission = yield* makeSandboxAdmission(900);
				const holder = yield* admitted(admission, "system/core", "interactive");
				const processScope = yield* acquireScope;
				yield* admission.reserveProcess("user/data", 1).pipe(Scope.provide(processScope));
				const queued = yield* admitted(admission, "user/data", "background");
				expect(yield* queued.done).toBe(false);
				expect(admission.leased("user/data")).toBe(false);

				yield* holder.release;
				expect(yield* queued.done).toBe(true);
				expect(admission.leased("user/data")).toBe(true);
				yield* queued.release;
				yield* Scope.close(processScope, Exit.void);
				expect(admission.snapshot()).toMatchObject(idleSnapshot);
			}),
		),
	testTimeout,
);

it.effect(
	"releases fair admission tickets and reservations exactly once",
	() =>
		Effect.scoped(
			Effect.gen(function* () {
				const admission = yield* makeSandboxAdmission(1024);
				const idle = idleSnapshot;

				const held = yield* acquireScope;
				yield* admission.reserveRun("system/core", "background").pipe(Scope.provide(held));
				const waiters = yield* Effect.forEach(
					Array.from({ length: SANDBOX_LIMITS.admission.waitingRuns }),
					() =>
						Effect.scoped(admission.reserveRun("user/core", "background")).pipe(
							Effect.forkScoped({ startImmediately: true }),
						),
				);
				yield* Effect.yieldNow;
				expect(admission.snapshot()).toMatchObject({
					reservations: 1,
					waiting: SANDBOX_LIMITS.admission.waitingRuns,
				});
				const overload = yield* Effect.flip(
					Effect.scoped(admission.reserveRun("user/core", "background")),
				);
				expect(overload.kind).toBe("resource-unavailable");
				yield* Effect.forEach(waiters, Fiber.interrupt);
				yield* closeTwice(held);
				expect(admission.snapshot()).toMatchObject(idle);

				const leaseScope = yield* acquireScope;
				const failedStartup = yield* acquireScope;
				const lease = yield* admission
					.reserveRun("user/data", "interactive")
					.pipe(Scope.provide(leaseScope));
				expect(admission.snapshot().bytes).toBe(idle.bytes + 336 * MiB);
				yield* admission.reserveProcess("user/data", 1, lease).pipe(Scope.provide(failedStartup));
				yield* closeTwice(failedStartup);
				expect(admission.snapshot()).toMatchObject({ processes: 0, bytes: idle.bytes + 208 * MiB });

				const crashed = yield* acquireScope;
				const firstAttempt = yield* acquireScope;
				yield* admission.reserveProcess("user/data", 2, lease).pipe(Scope.provide(crashed));
				yield* lease
					.enter({ generation: 2, lane: "interactive", instance: "user/data" })
					.pipe(Scope.provide(firstAttempt));
				expect(admission.snapshot()).toMatchObject({ runs: 1, bytes: idle.bytes + 336 * MiB });
				yield* closeTwice(firstAttempt);
				yield* closeTwice(crashed);
				expect(admission.snapshot()).toMatchObject({ runs: 0, bytes: idle.bytes + 208 * MiB });

				const recovered = yield* acquireScope;
				const retry = yield* acquireScope;
				yield* admission.reserveProcess("user/data", 3, lease).pipe(Scope.provide(recovered));
				yield* lease
					.enter({ generation: 3, lane: "interactive", instance: "user/data" })
					.pipe(Scope.provide(retry));
				yield* closeTwice(retry);
				yield* closeTwice(leaseScope);
				expect(admission.snapshot()).toMatchObject({ processes: 1, bytes: idle.bytes + 128 * MiB });
				yield* closeTwice(recovered);
				expect(admission.snapshot()).toMatchObject(idle);
			}),
		),
	testTimeout,
);
