import { SandboxRunError } from "@ryot-io/contract/errors";
import { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import { Clock, Context, Deferred, Effect, Layer, Schema } from "effect";
import type { Scope } from "effect";

import { SANDBOX_LIMITS } from "../protocol/limits";
import { SandboxHostConfig } from "./config";
import { isResidentInstance } from "./instance";
import { recordSandboxAdmissionWait } from "./metrics";

const laneSchema = Schema.Struct({
	lane: ExecutionLane,
	generation: Schema.Int,
	instance: Schema.String,
});
const encodeLane = (lane: typeof laneSchema.Type) =>
	Schema.encodeEffect(Schema.fromJsonString(laneSchema))(lane).pipe(Effect.orDie);

type Waiter = {
	readonly queuedAt: number;
	readonly lease: LeaseState;
	readonly granted: Deferred.Deferred<void, SandboxRunError>;
};

type LeaseState = {
	bytes: number;
	closed: boolean;
	instance: string;
	entering: boolean;
	lane: ExecutionLane;
	startupBytes: number;
	startup: string | undefined;
	entered: string | undefined;
};

export class SandboxAdmissionLease extends Context.Service<
	SandboxAdmissionLease,
	{
		readonly enter: (
			input: typeof laneSchema.Type,
		) => Effect.Effect<void, SandboxRunError, Scope.Scope>;
	}
>()("@ryot-io/sandbox/host/admission/SandboxAdmissionLease") {}

const limitError = (message: string) =>
	new SandboxRunError({ message, kind: "resource-unavailable" });

export class SandboxSidecarAdmission extends Context.Service<SandboxSidecarAdmission>()(
	"@ryot-io/sandbox/host/admission/SandboxSidecarAdmission",
	{
		make: Effect.gen(function* () {
			const { plan } = yield* SandboxHostConfig;
			const clock = yield* Clock.Clock;
			const { slots } = plan;
			const capacity = plan.capacityBytes;
			yield* Effect.logInfo("Sandbox slots planned").pipe(
				Effect.annotateLogs({
					slots,
					capacityBytes: capacity,
					backgroundLimit: plan.backgroundLimit,
					hostCallBytes: plan.hostCalls.capacityBytes,
				}),
			);
			const changed = new Set<Deferred.Deferred<void>>();
			const queues: Record<ExecutionLane, Array<Waiter>> = {
				requested: [],
				background: [],
				interactive: [],
			};
			const waiting = () =>
				queues.interactive.length + queues.requested.length + queues.background.length;
			const instances = new Map<string, { bytes: number; generation: number }>();
			const leases = new WeakMap<SandboxAdmissionLease["Service"], LeaseState>();
			const open = new Set<LeaseState>();
			const lanes = new Map<string, number>();
			const state = { runs: 0, background: 0, reservations: 0, bytes: plan.residentBytes };
			let pressure = Deferred.makeUnsafe<void>();
			const admittedAt = {
				requested: Number.NEGATIVE_INFINITY,
				background: Number.NEGATIVE_INFINITY,
			};
			// While a person uses the server, runs nobody waits for keep to one slot: more of them would
			// slow the person's runs, which share the processor.
			const people = {
				runs: 0,
				quietAt: Number.NEGATIVE_INFINITY,
				left: Deferred.makeUnsafe<void>(),
			};
			const backgroundLimit = () =>
				people.runs > 0 || clock.currentTimeMillisUnsafe() < people.quietAt
					? 1
					: plan.backgroundLimit;
			const fits = (amount: number) => state.bytes + amount <= capacity;
			const startupBytes = (instance: string) =>
				isResidentInstance(instance) || (instances.get(instance)?.bytes ?? 0) > 0
					? 0
					: plan.slotBytes.process;
			// Idle lazy processes may hold the missing bytes, so a shortfall asks for one to be reclaimed.
			const admit = (lease: LeaseState) => {
				if (
					state.reservations >= slots ||
					(lease.lane !== "interactive" && state.background >= backgroundLimit())
				) {
					return false;
				}
				const startup = startupBytes(lease.instance);
				const amount = plan.slotBytes.run + startup;
				if (!fits(amount)) {
					Deferred.doneUnsafe(pressure, Effect.void);
					return false;
				}
				state.reservations++;
				if (lease.lane !== "interactive") {
					state.background++;
					admittedAt[lease.lane] = clock.currentTimeMillisUnsafe();
				}
				state.bytes += amount;
				lease.bytes = amount;
				lease.startupBytes = startup;
				return true;
			};
			// A lane precedes the lanes ahead of it once none of its runs was admitted while its oldest waiter waited.
			const overdueIn = (lane: "requested" | "background") => {
				const waiter = queues[lane][0];
				return waiter !== undefined &&
					state.background < backgroundLimit() &&
					clock.currentTimeMillisUnsafe() - Math.max(waiter.queuedAt, admittedAt[lane]) >=
						SANDBOX_LIMITS.admission.overdueMs
					? waiter
					: undefined;
			};
			const overdue = () => overdueIn("background") ?? overdueIn("requested");
			const head = () =>
				overdue() ?? queues.interactive[0] ?? queues.requested[0] ?? queues.background[0];
			const grant = () => {
				for (let next = head(); next !== undefined && admit(next.lease); next = head()) {
					queues[next.lease.lane].shift();
					Deferred.doneUnsafe(next.granted, Effect.void);
				}
			};
			yield* Effect.forever(
				Effect.gen(function* () {
					yield* Deferred.await(people.left);
					people.left = Deferred.makeUnsafe<void>();
					while (clock.currentTimeMillisUnsafe() < people.quietAt) {
						yield* Effect.sleep(people.quietAt - clock.currentTimeMillisUnsafe());
					}
					grant();
				}),
			).pipe(Effect.forkScoped);
			const withdraw = (lease: LeaseState) => {
				const queue = queues[lease.lane];
				const index = queue.findIndex((waiter) => waiter.lease === lease);
				return index === -1 ? undefined : queue.splice(index, 1)[0];
			};
			const notify = () => {
				const changes = [...changed];
				changed.clear();
				for (const waiter of changes) {
					Deferred.doneUnsafe(waiter, Effect.void);
				}
				grant();
			};
			// Registers synchronously with the failed check, so a release in between cannot be missed.
			const awaitChange = () => {
				const waiter = Deferred.makeUnsafe<void>();
				changed.add(waiter);
				Deferred.doneUnsafe(pressure, Effect.void);
				return Deferred.await(waiter).pipe(
					Effect.ensuring(Effect.sync(() => changed.delete(waiter))),
				);
			};
			const reserveBytes = Effect.fnUntraced(function* (
				amount: number,
				commit: () => void,
				valid: () => boolean,
			) {
				// A credited start already holds its bytes, so it never waits.
				if (amount > 0) {
					while (!fits(amount)) {
						if (!valid()) {
							return yield* limitError("Sandbox reservation owner closed while waiting");
						}
						yield* awaitChange();
					}
				}
				if (!valid()) {
					return yield* limitError("Sandbox reservation owner closed while waiting");
				}
				state.bytes += amount;
				commit();
				return undefined;
			});
			const releaseRun = (lease: LeaseState) => {
				if (lease.entered !== undefined) {
					state.runs--;
					const count = lanes.get(lease.entered) ?? 0;
					if (count <= 1) {
						lanes.delete(lease.entered);
					} else {
						lanes.set(lease.entered, count - 1);
					}
					lease.entered = undefined;
				}
				lease.entering = false;
				lease.startup = undefined;
				notify();
			};
			const reserveProcess = Effect.fn("SandboxSidecarAdmission.reserveProcess")(function* (
				instance: string,
				generation: number,
				firstLease?: SandboxAdmissionLease["Service"],
			) {
				if (instances.has(instance)) {
					return yield* limitError("Sandbox process generation already owns a reservation");
				}
				const lease = firstLease === undefined ? undefined : leases.get(firstLease);
				if (
					firstLease !== undefined &&
					(lease === undefined ||
						lease.closed ||
						lease.entering ||
						lease.entered !== undefined ||
						lease.instance !== instance)
				) {
					return yield* limitError("Sandbox startup requires an active unused admission lease");
				}
				const current = { bytes: 0, generation };
				const startup =
					lease === undefined
						? undefined
						: yield* encodeLane({ instance, generation, lane: lease.lane });
				instances.set(instance, current);
				if (lease !== undefined) {
					lease.entering = true;
				}
				yield* Effect.addFinalizer(() =>
					Effect.sync(() => {
						if (instances.get(instance) === current) {
							if (!isResidentInstance(instance)) {
								state.bytes -= current.bytes;
							}
							instances.delete(instance);
							if (lease !== undefined && !lease.closed && lease.startup === startup) {
								releaseRun(lease);
							}
							notify();
						}
					}),
				);
				const processBytes = isResidentInstance(instance) ? 0 : plan.slotBytes.process;
				const credit = Math.min(lease?.startupBytes ?? 0, processBytes);
				yield* reserveBytes(
					processBytes - credit,
					() => {
						current.bytes = plan.slotBytes.process;
						if (lease !== undefined) {
							lease.bytes -= credit;
							lease.startupBytes -= credit;
							lease.startup = startup;
							lease.entering = false;
						}
					},
					() => lease === undefined || !lease.closed,
				);
				return undefined;
			});
			/** `attended` says that a person asked for this run, so the server is in use. */
			const reserveRun = Effect.fn("SandboxSidecarAdmission.reserveRun")(function* (
				runInstance: string,
				lane: ExecutionLane,
				attended = lane === "interactive",
			) {
				const waitingAt = yield* Clock.currentTimeMillis;
				const lease: LeaseState = {
					lane,
					bytes: 0,
					closed: false,
					startupBytes: 0,
					entering: false,
					entered: undefined,
					startup: undefined,
					instance: runInstance,
				};
				yield* Effect.uninterruptibleMask((restore) =>
					Effect.gen(function* () {
						open.add(lease);
						if (attended) {
							people.runs++;
						}
						yield* Effect.addFinalizer(() =>
							Effect.sync(() => {
								if (attended) {
									people.runs--;
									people.quietAt =
										clock.currentTimeMillisUnsafe() + SANDBOX_LIMITS.admission.quietMs;
									Deferred.doneUnsafe(people.left, Effect.void);
								}
								lease.closed = true;
								open.delete(lease);
								const waiter = withdraw(lease);
								if (waiter !== undefined) {
									Deferred.doneUnsafe(
										waiter.granted,
										Effect.fail(limitError("Sandbox reservation owner closed while waiting")),
									);
								}
								releaseRun(lease);
								if (lease.bytes > 0) {
									state.reservations--;
									if (lease.lane !== "interactive") {
										state.background--;
									}
									state.bytes -= lease.bytes;
									lease.bytes = 0;
								}
								notify();
							}),
						);
						const ahead =
							lane === "interactive"
								? queues.interactive.length > 0 || overdue() !== undefined
								: queues.interactive.length > 0 ||
									queues.requested.length > 0 ||
									(lane === "background" && queues.background.length > 0) ||
									overdue() !== undefined;
						if (!ahead && admit(lease)) {
							return undefined;
						}
						if (waiting() >= SANDBOX_LIMITS.admission.waitingRuns) {
							return yield* limitError("Sandbox admission queue is full");
						}
						const waiter: Waiter = {
							lease,
							queuedAt: clock.currentTimeMillisUnsafe(),
							granted: Deferred.makeUnsafe<void, SandboxRunError>(),
						};
						queues[lane].push(waiter);
						// The pressure signal resumes reclamation synchronously, so bytes may already be free.
						grant();
						return yield* restore(Deferred.await(waiter.granted)).pipe(
							Effect.ensuring(
								Effect.sync(() => {
									if (withdraw(lease) !== undefined) {
										grant();
									}
								}),
							),
						);
					}),
				);
				const enter = Effect.fnUntraced(function* (target: typeof laneSchema.Type) {
					const key = yield* encodeLane(target);
					const instance = instances.get(target.instance);
					if (
						lease.closed ||
						lease.instance !== target.instance ||
						lease.lane !== target.lane ||
						lease.entering ||
						lease.entered !== undefined ||
						instance?.generation !== target.generation ||
						instance.bytes === 0 ||
						(lanes.get(key) ?? 0) >= slots * 2
					) {
						return yield* limitError(
							"Sandbox lane admission rejected its generation or outstanding count",
						);
					}
					lease.entering = true;
					yield* Effect.addFinalizer(() => Effect.sync(() => releaseRun(lease)));
					if (instances.get(target.instance) !== instance) {
						return yield* limitError("Sandbox generation closed during admission");
					}
					lease.entering = false;
					lease.startup = undefined;
					state.bytes -= lease.startupBytes;
					lease.bytes -= lease.startupBytes;
					lease.startupBytes = 0;
					notify();
					lease.entered = key;
					state.runs++;
					lanes.set(key, (lanes.get(key) ?? 0) + 1);
					return undefined;
				});
				const service = { enter };
				yield* recordSandboxAdmissionWait((yield* Clock.currentTimeMillis) - waitingAt);
				leases.set(service, lease);
				return service;
			});
			return {
				reserveRun,
				reserveProcess,
				leased: (instance: string) =>
					[...open].some((lease) => lease.instance === instance && lease.bytes > 0),
				snapshot: () => ({
					...state,
					capacity,
					processes: instances.size,
					waiting: waiting() + changed.size,
				}),
				pressure: Effect.suspend(() => Deferred.await(pressure)).pipe(
					Effect.andThen(
						Effect.sync(() => {
							pressure = Deferred.makeUnsafe<void>();
						}),
					),
				),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
