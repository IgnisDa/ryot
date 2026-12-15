import { expect } from "bun:test";

import { BunCrypto } from "@effect/platform-bun";
import type { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import { sandboxSubjectUserId } from "@ryot-io/contract/modules/scripts/schemas";
import { SandboxScriptId, UserId } from "@ryot-io/contract/schema/brands";
import { hostSuccess } from "@ryot-io/plugin-backend-sdk/wire";
import { assert } from "@ryot-io/testing/assert";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { layer } from "@voila.dev/effect-bun-test";
import {
	Clock,
	Context,
	Deferred,
	Effect,
	Exit,
	Fiber,
	Layer,
	Metric,
	Queue,
	Schema,
	Scope,
} from "effect";
import { ChildProcessSpawner } from "effect/process";
import { TestClock } from "effect/testing";

import { MiB, SANDBOX_LIMITS } from "../protocol/limits";
import {
	type SidecarDoneFrame,
	SidecarHostCallFrame,
	SidecarHostResultFrame,
	type SidecarInboundFrame,
	type SidecarOutboundFrame as OutboundFrame,
	type SidecarRunFrame,
} from "../protocol/messages";
import { SandboxSidecarAdmission } from "./admission";
import { SandboxExecutionAuthority } from "./authority";
import { SandboxSidecarClient } from "./client";
import { SandboxHostConfig } from "./config";
import { CRASH_WINDOW_MS } from "./crash-store";
import { makeUserPluginRevision } from "./executor.test-support";
import { idleBytes } from "./gate.test-support";
import { hostCallArgs, hostCallFrame } from "./host-call-args.test-support";
import { SandboxHostCallGate, type SandboxHostCallGateRegistration } from "./host-call-gate";
import { makeSandboxHostConfigLayer, slotPlan } from "./host.test-support";
import type { SandboxRunInput } from "./invocation";
import { memoryPinnedJournal } from "./pinned-journal.test-support";
import type { SandboxPrincipal } from "./principal";
import { SandboxSidecarQuarantine } from "./quarantine";
import { type SandboxRecoveryIdentity, SandboxRecoveryStore } from "./recovery-store";
import { makeUserPrincipal, makeUserSubject } from "./run-input.test-support";
import { type SandboxSidecarRun, SandboxSidecarSupervisor } from "./supervisor";

type RunFrame = typeof SidecarRunFrame.Type;
type DoneFrame = typeof SidecarDoneFrame.Type;
type HostCallFrame = typeof SidecarHostCallFrame.Type;
type RecoveryState = { recoveries: number; suspended: boolean };
type RecoveryOperation = "read" | "clear" | "resume" | "collateral";
type ConnectSettings = Parameters<SandboxSidecarClient["Service"]["connect"]>[0];
type HostResultFrame = Extract<SidecarInboundFrame, { readonly type: "hostResult" }>;
type Connection = Effect.Success<ReturnType<SandboxSidecarClient["Service"]["connect"]>>;
type MutableRecoveryState = RecoveryState & {
	readonly eventIds: Set<string>;
	healthyEpoch: string | undefined;
};
type HostDispatch = {
	readonly seq: number;
	readonly name: string;
	readonly handle: string;
	readonly generation: number;
};
type PreparedInput = {
	readonly handle: string;
	readonly instance: string;
	readonly generation: number;
	readonly input: RunFrame["input"];
};
type ProtectionEvent = {
	readonly trust: "user" | "system";
	readonly principal: SandboxPrincipal;
	readonly type: "open" | "strike" | "survived";
};
type RecordingEvent = {
	readonly at?: number;
	readonly type: string;
	readonly handle?: string;
	readonly instance: string;
	readonly generation: number;
	readonly frame?: OutboundFrame | SidecarInboundFrame;
};

type RecoveryCall = RecoveryState & {
	readonly pinHash: string;
	readonly instance: string;
	readonly eventId?: string;
	readonly executionId: string;
	readonly healthyEpoch?: string;
	readonly operation: RecoveryOperation;
};

type RecordedConnection = {
	closeHeld: boolean;
	finalized: boolean;
	readonly pid: number;
	connection?: Connection;
	readonly instance: string;
	readonly generation: number;
	readonly connectedAt: number;
	readonly retired: Array<string>;
	readonly registered: Set<string>;
	readonly settings: ConnectSettings;
	readonly nextRun: Queue.Queue<RunFrame>;
	readonly sent: Array<SidecarInboundFrame>;
	readonly incoming: Queue.Queue<OutboundFrame>;
	readonly closeAllowed: Deferred.Deferred<void>;
	readonly exitConfirmed: Deferred.Deferred<void>;
	readonly readyConsumed: Deferred.Deferred<void>;
	readonly closeRequested: Deferred.Deferred<void>;
	readonly drainingReceived: Deferred.Deferred<void>;
	readonly nextHostResult: Queue.Queue<HostResultFrame>;
	readonly nextCancel: Queue.Queue<Extract<SidecarInboundFrame, { readonly type: "cancel" }>>;
};

type HarnessService = {
	readonly events: Array<RecordingEvent>;
	readonly recoveryCalls: Array<RecoveryCall>;
	readonly hostDispatches: Array<HostDispatch>;
	readonly prepareInputs: Array<PreparedInput>;
	readonly connections: Array<RecordedConnection>;
	readonly protectionEvents: Array<ProtectionEvent>;
	readonly recoveryNotifications: Queue.Queue<RecoveryCall>;
	readonly connectionsAdded: Queue.Queue<RecordedConnection>;
	readonly recoveryStates: Map<string, MutableRecoveryState>;
	readonly connect: SandboxSidecarClient["Service"]["connect"];
	readonly delayClose: (generation: number) => Effect.Effect<void>;
	readonly confirmClose: (generation: number) => Effect.Effect<void>;
	readonly emit: (generation: number, frame: OutboundFrame) => Effect.Effect<void>;
	readonly complete: (connection: RecordedConnection, run: RunFrame) => Effect.Effect<void>;
};

class SupervisorTestHarness extends Context.Service<SupervisorTestHarness, HarnessService>()(
	"@ryot-io/sandbox/host/supervisor.test/SupervisorTestHarness",
) {}

const userId = UserId.make("gate-user");
const otherUserId = UserId.make("other-user");
const userCoreInstance = `user/${userId}/core`;
const moduleSource = "export default async () => null;";
const dataRuntimeImports = ["@ryot-io/plugin-backend-sdk/fflate"];

const makeRecordingHarness = Effect.gen(function* () {
	const connections: Array<RecordedConnection> = [];
	const connectionsAdded = yield* Queue.unbounded<RecordedConnection>();
	const events: Array<RecordingEvent> = [];
	const hostDispatches: Array<HostDispatch> = [];
	const prepareInputs: Array<PreparedInput> = [];
	const protectionEvents: Array<ProtectionEvent> = [];
	const recoveryCalls: Array<RecoveryCall> = [];
	const recoveryNotifications = yield* Queue.unbounded<RecoveryCall>();
	const recoveryStates = new Map<string, MutableRecoveryState>();

	const recordFor = (generation: number) => {
		const record = connections.find((candidate) => candidate.generation === generation);
		if (record === undefined) {
			throw new Error(`No recording connection for generation ${generation}`);
		}
		return record;
	};

	const connect: SandboxSidecarClient["Service"]["connect"] = Effect.fnUntraced(function* (
		settings: ConnectSettings,
	) {
		const connectedAt = yield* Clock.currentTimeMillis;
		const generation = settings.generation;
		const instance = `${settings.trust}/${settings.tier}`;
		const pid = ChildProcessSpawner.ProcessId(20_000 + generation);
		const incoming = yield* Queue.unbounded<OutboundFrame>();
		const nextRun = yield* Queue.unbounded<RunFrame>();
		const nextHostResult = yield* Queue.unbounded<HostResultFrame>();
		const nextCancel =
			yield* Queue.unbounded<Extract<SidecarInboundFrame, { readonly type: "cancel" }>>();
		const closeRequested = yield* Deferred.make<void>();
		const closeAllowed = yield* Deferred.make<void>();
		const exitConfirmed = yield* Deferred.make<void>();
		const readyConsumed = yield* Deferred.make<void>();
		const drainingReceived = yield* Deferred.make<void>();
		const record: RecordedConnection = {
			pid,
			nextRun,
			incoming,
			instance,
			sent: [],
			settings,
			generation,
			nextCancel,
			connectedAt,
			retired: [],
			closeAllowed,
			exitConfirmed,
			readyConsumed,
			nextHostResult,
			closeRequested,
			closeHeld: false,
			finalized: false,
			drainingReceived,
			registered: new Set(),
		};
		const connectionClose = Effect.uninterruptible(
			Effect.gen(function* () {
				if (!(yield* Deferred.isDone(closeRequested))) {
					events.push({ instance, generation, type: "close-request" });
					yield* Deferred.succeed(closeRequested, undefined);
				}
				if (record.closeHeld) {
					yield* Deferred.await(closeAllowed);
				}
				if (!record.finalized) {
					record.finalized = true;
					events.push({ instance, generation, type: "exit-confirmed" });
					yield* Deferred.succeed(exitConfirmed, undefined);
				}
				return undefined;
			}),
		);
		const connection: Connection = {
			pid,
			generation,
			close: connectionClose,
			exit: Deferred.await(exitConfirmed).pipe(Effect.as(ChildProcessSpawner.ExitCode(0))),
			register: (handle) =>
				Effect.sync(() => {
					record.registered.add(handle);
					events.push({ handle, instance, generation, type: "register" });
				}).pipe(Effect.as(undefined)),
			retire: (handle) =>
				Effect.sync(() => {
					record.registered.delete(handle);
					record.retired.push(handle);
					events.push({ handle, instance, generation, type: "retire" });
				}),
			next: Effect.gen(function* () {
				const frame = yield* Queue.take(incoming);
				if (frame.type === "ready") {
					yield* Deferred.succeed(readyConsumed, undefined);
				}
				if (frame.type === "draining") {
					yield* Deferred.succeed(drainingReceived, undefined);
				}
				return frame;
			}),
			send: (frame, released) =>
				Effect.gen(function* () {
					released?.();
					record.sent.push(frame);
					events.push({ frame, instance, generation, type: "send", handle: frame.handle });
					if (frame.type === "run") {
						yield* Queue.offer(nextRun, frame);
					}
					if (frame.type === "cancel") {
						yield* Queue.offer(nextCancel, frame);
					}
					if (frame.type === "hostResult") {
						yield* Queue.offer(nextHostResult, frame);
					}
				}),
		};
		record.connection = connection;

		events.push({ instance, generation, at: connectedAt, type: "connect" });
		connections.push(record);
		yield* Queue.offer(connectionsAdded, record);
		yield* Queue.offer(incoming, {
			generation,
			type: "ready",
			seccompOnly: false,
			heapHeadroomBytes: SANDBOX_LIMITS.sidecar.heapHeadroomBytes,
		});
		yield* Effect.addFinalizer(() => connectionClose);
		return connection;
	});

	return {
		events,
		connect,
		connections,
		prepareInputs,
		recoveryCalls,
		hostDispatches,
		recoveryStates,
		connectionsAdded,
		protectionEvents,
		recoveryNotifications,
		delayClose: (generation) =>
			Effect.sync(() => {
				recordFor(generation).closeHeld = true;
			}),
		confirmClose: (generation) =>
			Effect.gen(function* () {
				const record = recordFor(generation);
				record.closeHeld = false;
				yield* Deferred.succeed(record.closeAllowed, undefined);
				return undefined;
			}),
		complete: (record, run) =>
			Queue.offer(record.incoming, {
				seq: 0,
				type: "done",
				handle: run.handle,
				generation: run.generation,
				console: { entries: [], truncated: false },
				outcome: { value: null, status: "completed" },
				usage: { cpuWaitMs: 0, heapBytes: 0, externalBytes: 0 },
			} satisfies DoneFrame).pipe(Effect.asVoid),
		emit: (generation, frame) => {
			const record = recordFor(generation);
			if (frame.type === "draining" || frame.type === "fatal") {
				events.push({
					frame,
					generation,
					...(frame.type === "fatal" ? { handle: frame.handle } : {}),
					type: frame.type,
					instance: record.instance,
				});
			}
			return Queue.offer(record.incoming, frame).pipe(Effect.asVoid);
		},
	} satisfies HarnessService;
});

const configLayer = makeSandboxHostConfigLayer({ plan: slotPlan(1904) });
const harnessLayer = Layer.effect(SupervisorTestHarness, makeRecordingHarness);
const clientLayer = Layer.effect(
	SandboxSidecarClient,
	Effect.map(SupervisorTestHarness, ({ connect }) => ({ connect })),
).pipe(Layer.provideMerge(harnessLayer));
const admissionLayer = Layer.effect(SandboxSidecarAdmission, SandboxSidecarAdmission.make).pipe(
	Layer.provideMerge(configLayer),
);
const authorityLayer = Layer.succeed(SandboxExecutionAuthority, {
	resolve: (_principal: SandboxPrincipal) => Effect.succeed("user"),
});
const recoveryKey = (executionId: string, instance: string, pinHash: string) =>
	JSON.stringify([executionId, instance, pinHash]);
const recoveryStateFor = (
	harness: HarnessService,
	executionId: string,
	instance: string,
	pinHash: string,
) => {
	const key = recoveryKey(executionId, instance, pinHash);
	let state = harness.recoveryStates.get(key);
	if (state === undefined) {
		state = { recoveries: 0, suspended: false, eventIds: new Set(), healthyEpoch: undefined };
		harness.recoveryStates.set(key, state);
	}
	return state;
};
const copyRecoveryState = (state: MutableRecoveryState): RecoveryState => ({
	suspended: state.suspended,
	recoveries: state.recoveries,
});
const publishRecoveryCall = (
	harness: HarnessService,
	call: Omit<RecoveryCall, "suspended" | "recoveries">,
	state: MutableRecoveryState,
) =>
	Effect.gen(function* () {
		const event = { ...call, ...copyRecoveryState(state) } satisfies RecoveryCall;
		harness.recoveryCalls.push(event);
		yield* Queue.offer(harness.recoveryNotifications, event);
		return copyRecoveryState(state);
	});

const quarantineLayer = Layer.effect(
	SandboxSidecarQuarantine,
	Effect.map(SupervisorTestHarness, (harness) => ({
		open: (principal: SandboxPrincipal, trust: "user" | "system") =>
			Effect.sync(() => {
				harness.protectionEvents.push({ trust, principal, type: "open" });
				return {
					probation: false,
					identities: ["test"],
					survived: Effect.sync(() => {
						harness.protectionEvents.push({ trust, principal, type: "survived" });
					}),
					recordCrash: Effect.sync(() => {
						harness.protectionEvents.push({ trust, principal, type: "strike" });
					}),
				};
			}),
	})),
).pipe(Layer.provideMerge(harnessLayer));
const recoveryStoreLayer = Layer.effect(
	SandboxRecoveryStore,
	Effect.map(SupervisorTestHarness, (harness) => ({
		read: ({ pinHash, instance, executionId }: SandboxRecoveryIdentity) => {
			const state = recoveryStateFor(harness, executionId, instance, pinHash);
			return publishRecoveryCall(
				harness,
				{ pinHash, instance, executionId, operation: "read" },
				state,
			);
		},
		clear: ({ pinHash, instance, executionId }: SandboxRecoveryIdentity) => {
			const state = recoveryStateFor(harness, executionId, instance, pinHash);
			state.recoveries = 0;
			state.suspended = false;
			state.eventIds.clear();
			state.healthyEpoch = undefined;
			return publishRecoveryCall(
				harness,
				{ pinHash, instance, executionId, operation: "clear" },
				state,
			);
		},
		resume: ({ pinHash, instance, executionId }: SandboxRecoveryIdentity, healthyEpoch: string) => {
			const state = recoveryStateFor(harness, executionId, instance, pinHash);
			if (state.healthyEpoch !== healthyEpoch) {
				state.healthyEpoch = healthyEpoch;
				state.suspended = false;
			}
			return publishRecoveryCall(
				harness,
				{ pinHash, instance, executionId, healthyEpoch, operation: "resume" },
				state,
			);
		},
		collateral: ({ pinHash, instance, executionId }: SandboxRecoveryIdentity, eventId: string) => {
			const state = recoveryStateFor(harness, executionId, instance, pinHash);
			if (!state.eventIds.has(eventId)) {
				state.eventIds.add(eventId);
				if (state.recoveries < 3) {
					state.recoveries++;
				} else {
					state.suspended = true;
				}
			}
			return publishRecoveryCall(
				harness,
				{ pinHash, eventId, instance, executionId, operation: "collateral" },
				state,
			);
		},
	})),
).pipe(Layer.provideMerge(harnessLayer));
const dependencyLayer = Layer.mergeAll(
	clientLayer,
	admissionLayer,
	authorityLayer,
	quarantineLayer,
	recoveryStoreLayer,
	TestClock.layer(),
	BunCrypto.layerSecureRandom,
);

const getConnection = (harness: HarnessService, instance: string, afterGeneration = 0) => {
	const record = harness.connections.find(
		(candidate) => candidate.instance === instance && candidate.generation > afterGeneration,
	);
	if (record === undefined) {
		throw new Error(`No connection for ${instance} after ${afterGeneration}`);
	}
	return record;
};

const getClientConnection = (record: RecordedConnection) => {
	if (record.connection === undefined) {
		throw new Error(`No client connection for generation ${record.generation}`);
	}
	return record.connection;
};

const awaitConnection = (
	harness: HarnessService,
	instance: string,
	afterGeneration = 0,
): Effect.Effect<RecordedConnection> =>
	Effect.suspend(() => {
		const record = harness.connections.find(
			(candidate) => candidate.instance === instance && candidate.generation > afterGeneration,
		);
		return record === undefined
			? Queue.take(harness.connectionsAdded).pipe(
					Effect.andThen(awaitConnection(harness, instance, afterGeneration)),
				)
			: Deferred.await(record.readyConsumed).pipe(Effect.as(record));
	});

const awaitRecoveryCall = (
	harness: HarnessService,
	predicate: (call: RecoveryCall) => boolean,
): Effect.Effect<RecoveryCall> =>
	Effect.suspend(() => {
		const call = harness.recoveryCalls.find(predicate);
		return call === undefined
			? Queue.take(harness.recoveryNotifications).pipe(
					Effect.andThen(awaitRecoveryCall(harness, predicate)),
				)
			: Effect.succeed(call);
	});

const inputMarker = (input: RunFrame["input"]): unknown =>
	typeof input === "object" && input !== null ? Reflect.get(input, "marker") : undefined;

const runMarker = (run: RunFrame) => inputMarker(run.input);

const sentRunFrames = (connection: RecordedConnection) =>
	connection.sent.filter((frame): frame is RunFrame => frame.type === "run");

const makePrincipal = (
	runtimeImports: ReadonlyArray<string>,
	scriptSlug = "supervisor-script",
	owner = userId,
): SandboxPrincipal =>
	makeUserPrincipal({
		subject: makeUserSubject(owner),
		contentHash: sha256Hex(moduleSource),
		scriptId: SandboxScriptId.make(scriptSlug),
		metadata: { runtimeImports, kind: "operation" },
		pluginRevision: makeUserPluginRevision({
			ownerId: owner,
			compiledHashes: { [scriptSlug]: sha256Hex(moduleSource) },
		}),
	});

const makePrepare =
	(harness: HarnessService, input: RunFrame["input"] = null): SandboxSidecarRun["prepare"] =>
	(identity) =>
		Effect.gen(function* () {
			harness.prepareInputs.push({
				input,
				handle: identity.handle,
				instance: identity.instance,
				generation: identity.generation,
			});
			const startedAt = yield* Clock.currentTimeMillis;
			let settledMs = 0;
			let closed = false;
			const gate: SandboxHostCallGateRegistration = {
				journal: undefined,
				inlineEntries: Effect.succeed([]),
				pendingEntries: Effect.succeed([]),
				transientMemory: () => ({ used: 0, waiting: 0, capacity: 0 }),
				extend: (milliseconds) =>
					Effect.sync(() => {
						settledMs += milliseconds;
					}),
				scriptBudget: Clock.currentTimeMillis.pipe(
					Effect.map((now) => ({
						settledMs,
						remainingMs: Math.max(0, CRASH_WINDOW_MS - (now - startedAt) + settledMs),
					})),
				),
				close: Effect.sync(() => {
					if (!closed) {
						closed = true;
						harness.events.push({
							type: "gate-close",
							handle: identity.handle,
							instance: identity.instance,
							generation: identity.generation,
						});
					}
				}),
				dispatch: (frame, deliver) =>
					Effect.gen(function* () {
						yield* Effect.sync(() =>
							harness.hostDispatches.push({
								seq: frame.seq,
								name: frame.name,
								handle: frame.handle,
								generation: frame.generation,
							}),
						);
						const reply = yield* Schema.decodeEffect(SidecarHostResultFrame)({
							seq: frame.seq,
							type: "hostResult",
							handle: frame.handle,
							generation: frame.generation,
							result: { status: "success", value: { data: null, success: true } },
						}).pipe(Effect.orDie);
						if (deliver !== undefined) {
							yield* deliver(reply, () => undefined);
						}
						return reply;
					}),
			};
			return {
				gate,
				input,
				finish: () => Effect.void,
				module: { source: moduleSource, sha256: sha256Hex(moduleSource) },
			};
		});

const committedHostCall = (run: RunFrame, seq: number): Effect.Effect<HostCallFrame> =>
	hostCallFrame({
		seq,
		handle: run.handle,
		args: { args: [] },
		name: "committedAction",
		generation: run.generation,
	});

const startRun = (
	supervisor: SandboxSidecarSupervisor["Service"],
	harness: HarnessService,
	runtimeImports: ReadonlyArray<string> = [],
	options: {
		readonly pinHash?: string;
		readonly lane?: ExecutionLane;
		readonly executionId?: string;
		readonly runLane?: ExecutionLane;
		readonly principal?: SandboxPrincipal;
		readonly prepare?: SandboxSidecarRun["prepare"];
		readonly leaseAcquired?: Deferred.Deferred<void>;
	} = {},
) =>
	Effect.scoped(
		Effect.gen(function* () {
			const principal = options.principal ?? makePrincipal(runtimeImports);
			const lease = yield* supervisor.reserve(principal, options.lane ?? "interactive");
			if (options.leaseAcquired !== undefined) {
				yield* Deferred.succeed(options.leaseAcquired, undefined);
			}
			return yield* supervisor.run({
				lease,
				principal,
				prepare: options.prepare ?? makePrepare(harness),
				pinHash: options.pinHash ?? sha256Hex(moduleSource),
				lane: options.runLane ?? options.lane ?? "interactive",
				executionId: options.executionId ?? (yield* randomUuid),
			});
		}),
	);

const withSupervisor = <A, E, R>(
	work: (context: {
		readonly harness: HarnessService;
		readonly admission: SandboxSidecarAdmission["Service"];
		readonly supervisor: SandboxSidecarSupervisor["Service"];
	}) => Effect.Effect<A, E, R>,
) =>
	Effect.scoped(
		Effect.gen(function* () {
			const admission = yield* SandboxSidecarAdmission;
			const harness = yield* SupervisorTestHarness;
			const scope = yield* Scope.make();
			yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
			const supervisor = yield* SandboxSidecarSupervisor.make.pipe(
				Effect.provideService(Scope.Scope, scope),
			);
			const result = yield* work({ harness, admission, supervisor });
			yield* Scope.close(scope, Exit.void);
			expect(harness.connections.every((connection) => connection.finalized)).toBe(true);
			expect(harness.events.filter((event) => event.type === "exit-confirmed")).toHaveLength(
				harness.connections.length,
			);
			expect(admission.snapshot()).toMatchObject({ runs: 0, processes: 0, bytes: idleBytes });
			return result;
		}),
	);

const connectionsOf = (harness: HarnessService, instance: string) =>
	harness.connections.filter((connection) => connection.instance === instance);

const systemAuthority = Effect.provideService(SandboxExecutionAuthority, {
	resolve: () => Effect.succeed("system" as const),
});

type ReadyFrame = Extract<OutboundFrame, { readonly type: "ready" }>;
const withReadyFrame = (harness: HarnessService, change: (frame: ReadyFrame) => ReadyFrame) =>
	Effect.provideService(SandboxSidecarClient, {
		connect: (settings) =>
			harness
				.connect(settings)
				.pipe(
					Effect.map((connection) => ({
						...connection,
						next: connection.next.pipe(
							Effect.map((frame) => (frame.type === "ready" ? change(frame) : frame)),
						),
					})),
				),
	});

const supervisorTest = <A, E>(
	name: string,
	effect: () => Effect.Effect<A, E, Scope.Scope | Layer.Success<typeof dependencyLayer>>,
) => layer(Layer.fresh(dependencyLayer))((test) => test.effect(name, effect, testTimeout));

supervisorTest("returns no recovery identity from a run that recorded no failure", () =>
	withSupervisor(({ harness, supervisor }) =>
		Effect.gen(function* () {
			const fiber = yield* startRun(supervisor, harness).pipe(
				Effect.forkScoped({ startImmediately: true }),
			);
			const core = yield* awaitConnection(harness, "user/core");
			yield* harness.complete(core, yield* Queue.take(core.nextRun));
			expect((yield* Fiber.join(fiber)).recovery).toBeUndefined();
		}),
	),
);

supervisorTest("resolves authority once to reserve and run an execution", () => {
	let resolutions = 0;
	return withSupervisor(({ harness, supervisor }) =>
		Effect.gen(function* () {
			const fiber = yield* startRun(supervisor, harness).pipe(
				Effect.forkScoped({ startImmediately: true }),
			);
			const core = yield* awaitConnection(harness, "user/core");
			yield* harness.complete(core, yield* Queue.take(core.nextRun));
			yield* Fiber.join(fiber);
			expect(resolutions).toBe(1);
		}),
	).pipe(
		Effect.provideService(SandboxExecutionAuthority, {
			resolve: () =>
				Effect.sync(() => {
					resolutions++;
					return "user" as const;
				}),
		}),
	);
});

supervisorTest("starts lazy tiers once and stops them only when idle", () =>
	withSupervisor(({ harness, admission, supervisor }) =>
		Effect.gen(function* () {
			expect(harness.connections.map((connection) => connection.instance)).toEqual(["system/core"]);
			const firstFiber = yield* startRun(supervisor, harness, dataRuntimeImports).pipe(
				Effect.forkScoped({ startImmediately: true }),
			);
			const data = yield* awaitConnection(harness, "user/data");
			const firstRun = yield* Queue.take(data.nextRun);
			const secondFiber = yield* startRun(supervisor, harness, dataRuntimeImports).pipe(
				Effect.forkScoped({ startImmediately: true }),
			);
			const secondRun = yield* Queue.take(data.nextRun);
			expect(
				harness.connections.filter((connection) => connection.instance === "user/data"),
			).toHaveLength(1);
			expect(data.settings).toMatchObject({ tier: "data", trust: "user" });
			const clientConnection = getClientConnection(data);
			expect(clientConnection.generation).toBe(data.generation);
			expect(clientConnection.pid).toBe(data.pid);
			expect(firstRun.module).toEqual({ source: moduleSource, sha256: sha256Hex(moduleSource) });
			expect(firstRun.input).toBeNull();
			expect(secondRun.module.sha256).toBe(sha256Hex(moduleSource));

			yield* TestClock.adjust("59 seconds");
			expect(supervisor.snapshot()).toEqual({
				totalExecutions: 2,
				activeExecutions: 2,
				maxActiveExecutions: 2,
			});
			const activeMetrics = yield* Metric.snapshot;
			expect(
				activeMetrics.find(
					(metric) =>
						metric.id === "ryot.sandbox.sidecar.outstanding_runs" &&
						metric.attributes?.["trust"] === "user" &&
						metric.attributes["snapshot"] === "data",
				)?.state,
			).toMatchObject({ value: 2 });
			expect(
				activeMetrics.find(
					(metric) =>
						metric.id === "ryot.sandbox.sidecar.events" &&
						metric.attributes?.["trust"] === "user" &&
						metric.attributes["snapshot"] === "data" &&
						metric.attributes["event"] === "ready",
				)?.state,
			).toMatchObject({ count: 1 });
			expect(
				activeMetrics
					.filter((metric) => metric.id.startsWith("ryot.sandbox.sidecar."))
					.every((metric) =>
						Object.keys(metric.attributes ?? {}).every((key) =>
							["unit", "trust", "event", "reason", "snapshot"].includes(key),
						),
					),
			).toBe(true);
			expect(data.finalized).toBe(false);
			yield* harness.complete(data, firstRun);
			yield* harness.complete(data, secondRun);
			yield* Fiber.join(firstFiber);
			yield* Fiber.join(secondFiber);
			expect(supervisor.snapshot()).toEqual({
				totalExecutions: 2,
				activeExecutions: 0,
				maxActiveExecutions: 2,
			});
			expect(data.registered).toEqual(new Set());
			expect(new Set(data.retired)).toEqual(new Set([firstRun.handle, secondRun.handle]));
			yield* TestClock.adjust("59 seconds");
			expect(data.finalized).toBe(false);
			yield* TestClock.adjust("1 second");
			yield* Deferred.await(data.exitConfirmed);
			expect(yield* clientConnection.exit).toBe(0);
			expect(admission.snapshot()).toMatchObject({ runs: 0, processes: 1, bytes: idleBytes });

			const replacementFiber = yield* startRun(supervisor, harness, dataRuntimeImports).pipe(
				Effect.forkScoped({ startImmediately: true }),
			);
			const replacement = yield* awaitConnection(harness, "user/data", data.generation);
			const replacementRun = yield* Queue.take(replacement.nextRun);
			expect(replacement.generation).toBeGreaterThan(data.generation);
			expect(
				harness.events.findIndex(
					(event) => event.type === "exit-confirmed" && event.generation === data.generation,
				),
			).toBeLessThan(
				harness.events.findIndex(
					(event) => event.type === "connect" && event.generation === replacement.generation,
				),
			);
			yield* harness.complete(replacement, replacementRun);
			yield* Fiber.join(replacementFiber);
			expect(supervisor.snapshot()).toEqual({
				totalExecutions: 3,
				activeExecutions: 0,
				maxActiveExecutions: 2,
			});
		}),
	).pipe(Effect.provideService(Metric.MetricRegistry, new Map())),
);

supervisorTest(
	"scheduling_lane_survives_durable_boundaries: the reserved lane reaches the run frame",
	() =>
		withSupervisor(({ harness, supervisor }) =>
			Effect.gen(function* () {
				const mismatch = yield* Effect.flip(
					startRun(supervisor, harness, [], { lane: "background", runLane: "interactive" }),
				);
				expect(mismatch.message).toBe("Sandbox admission does not match its principal");
				const fiber = yield* startRun(supervisor, harness, [], { lane: "background" }).pipe(
					Effect.forkScoped({ startImmediately: true }),
				);
				const [core] = connectionsOf(harness, "user/core");
				assert(core !== undefined);
				const run = yield* Queue.take(core.nextRun);
				expect(run.lane).toBe("background");
				yield* harness.complete(core, run);
				yield* Fiber.join(fiber);
			}),
		),
);

supervisorTest("respects generation and memory reservations when draining and recycling", () =>
	withSupervisor(({ harness, admission, supervisor }) =>
		Effect.gen(function* () {
			const firstFiber = yield* startRun(supervisor, harness, dataRuntimeImports).pipe(
				Effect.forkScoped({ startImmediately: true }),
			);
			const old = yield* awaitConnection(harness, "user/data");
			const firstRun = yield* Queue.take(old.nextRun);
			yield* harness.delayClose(old.generation);
			yield* harness.emit(old.generation, {
				reason: "memory",
				type: "draining",
				generation: old.generation,
			});
			yield* Deferred.await(old.drainingReceived);
			yield* Effect.yieldNow;
			const secondLeaseAcquired = yield* Deferred.make<void>();
			const secondPrepareStarted = yield* Deferred.make<void>();
			const secondFiber = yield* startRun(supervisor, harness, dataRuntimeImports, {
				leaseAcquired: secondLeaseAcquired,
				prepare: (identity) =>
					Deferred.succeed(secondPrepareStarted, undefined).pipe(
						Effect.andThen(makePrepare(harness)(identity)),
					),
			}).pipe(Effect.forkScoped({ startImmediately: true }));
			yield* Deferred.await(secondLeaseAcquired);
			yield* Effect.yieldNow;
			expect(yield* Deferred.isDone(secondPrepareStarted)).toBe(false);
			expect(
				harness.connections.filter((connection) => connection.instance === "user/data"),
			).toHaveLength(1);
			expect(admission.snapshot().processes).toBe(2);

			yield* harness.complete(old, firstRun);
			yield* Fiber.join(firstFiber);
			yield* Deferred.await(old.closeRequested);
			expect(old.finalized).toBe(false);
			expect(admission.snapshot().processes).toBe(2);
			expect(admission.snapshot().bytes).toBeGreaterThan(idleBytes + 128 * MiB);
			expect(yield* Deferred.isDone(secondPrepareStarted)).toBe(false);

			yield* harness.confirmClose(old.generation);
			const replacement = yield* awaitConnection(harness, "user/data", old.generation);
			const replacementRun = yield* Queue.take(replacement.nextRun);
			expect(old.finalized).toBe(true);
			expect(yield* Deferred.isDone(secondPrepareStarted)).toBe(true);
			expect(admission.snapshot().processes).toBe(2);
			const oldExit = harness.events.findIndex(
				(event) => event.type === "exit-confirmed" && event.generation === old.generation,
			);
			const oldGateClose = harness.events.findIndex(
				(event) => event.type === "gate-close" && event.generation === old.generation,
			);
			const oldCloseRequest = harness.events.findIndex(
				(event) => event.type === "close-request" && event.generation === old.generation,
			);
			const newConnect = harness.events.findIndex(
				(event) => event.type === "connect" && event.generation === replacement.generation,
			);
			expect(oldGateClose).toBeGreaterThanOrEqual(0);
			expect(oldCloseRequest).toBeGreaterThan(oldGateClose);
			expect(oldExit).toBeGreaterThan(oldCloseRequest);
			expect(newConnect).toBeGreaterThan(oldExit);

			yield* harness.complete(replacement, replacementRun);
			yield* Fiber.join(secondFiber);
		}),
	),
);

supervisorTest("keeps restart backoff across short-lived generations", () =>
	withSupervisor(({ harness }) =>
		Effect.gen(function* () {
			const first = getConnection(harness, "system/core");
			const failGeneration = (record: RecordedConnection) =>
				harness.emit(record.generation, {
					type: "fatal",
					handle: "unknown-handle",
					generation: record.generation,
					reason: "termination-ignored",
				});

			yield* failGeneration(first);
			yield* Deferred.await(first.exitConfirmed);
			yield* TestClock.adjust("999 millis");
			expect(connectionsOf(harness, "system/core")).toHaveLength(1);
			yield* TestClock.adjust("1 millis");
			const second = yield* awaitConnection(harness, "system/core", first.generation);
			expect(second.connectedAt - first.connectedAt).toBe(1000);

			yield* failGeneration(second);
			yield* Deferred.await(second.exitConfirmed);
			yield* TestClock.adjust("1999 millis");
			expect(connectionsOf(harness, "system/core")).toHaveLength(2);
			yield* TestClock.adjust("1 millis");
			const third = yield* awaitConnection(harness, "system/core", second.generation);
			expect(third.connectedAt - second.connectedAt).toBe(2000);

			yield* failGeneration(third);
			yield* Deferred.await(third.exitConfirmed);
			yield* TestClock.adjust("3999 millis");
			expect(connectionsOf(harness, "system/core")).toHaveLength(3);
			yield* TestClock.adjust("1 millis");
			const fourth = yield* awaitConnection(harness, "system/core", third.generation);
			expect(fourth.connectedAt - third.connectedAt).toBe(4000);

			yield* TestClock.adjust("60 seconds");
			yield* failGeneration(fourth);
			yield* Deferred.await(fourth.exitConfirmed);
			yield* TestClock.adjust("999 millis");
			expect(connectionsOf(harness, "system/core")).toHaveLength(4);
			yield* TestClock.adjust("1 millis");
			const fifth = yield* awaitConnection(harness, "system/core", fourth.generation);
			expect(fifth.connectedAt - fourth.connectedAt).toBe(61_000);
		}),
	),
);

supervisorTest(
	"restarts a resident sidecar with backoff after its replacement fails to start",
	() =>
		Effect.gen(function* () {
			const harness = yield* SupervisorTestHarness;
			let refuseStart = false;
			const overrideReady = withReadyFrame(harness, (frame) =>
				refuseStart
					? { ...frame, heapHeadroomBytes: SANDBOX_LIMITS.sidecar.heapHeadroomBytes + 1 }
					: frame,
			);
			yield* withSupervisor(({ supervisor }) =>
				Effect.gen(function* () {
					const first = getConnection(harness, "system/core");
					refuseStart = true;
					yield* harness.emit(first.generation, {
						type: "fatal",
						handle: "unknown-handle",
						generation: first.generation,
						reason: "termination-ignored",
					});
					yield* Deferred.await(first.exitConfirmed);
					yield* TestClock.adjust("1 second");
					const refused = yield* awaitConnection(harness, "system/core", first.generation);
					yield* Deferred.await(refused.exitConfirmed);
					refuseStart = false;

					const fiber = yield* startRun(supervisor, harness).pipe(
						Effect.forkScoped({ startImmediately: true }),
					);
					yield* TestClock.adjust("1999 millis");
					expect(connectionsOf(harness, "system/core")).toHaveLength(2);
					yield* TestClock.adjust("1 millis");
					const replacement = yield* awaitConnection(harness, "system/core", refused.generation);
					expect(replacement.connectedAt - refused.connectedAt).toBe(2000);
					yield* harness.complete(replacement, yield* Queue.take(replacement.nextRun));
					yield* Fiber.join(fiber);
				}),
			).pipe(overrideReady, systemAuthority);
		}),
);

supervisorTest("does not cancel or kill a generation when cancelled before prepare completes", () =>
	withSupervisor(({ harness, admission, supervisor }) =>
		Effect.gen(function* () {
			const resident = getConnection(harness, "system/core");
			const before = admission.snapshot();
			const prepareStarted = yield* Deferred.make<void>();
			const releasePrepare = yield* Deferred.make<void>();
			const runFiber = yield* startRun(supervisor, harness, [], {
				prepare: (identity) =>
					Deferred.succeed(prepareStarted, undefined).pipe(
						Effect.andThen(Deferred.await(releasePrepare)),
						Effect.andThen(makePrepare(harness)(identity)),
					),
			}).pipe(Effect.forkScoped({ startImmediately: true }));
			yield* Deferred.await(prepareStarted);
			expect(admission.snapshot().runs).toBe(1);
			yield* Fiber.interrupt(runFiber);
			expect(resident.sent).toEqual([]);
			expect(resident.finalized).toBe(false);
			expect(
				harness.events.some(
					(event) => event.type === "close-request" && event.generation === resident.generation,
				),
			).toBe(false);
			expect(admission.snapshot()).toMatchObject({ runs: 0, processes: 1, bytes: before.bytes });
		}),
	).pipe(systemAuthority),
);

supervisorTest(
	"disposes the generation after grace when a cancel gets no done until exit is confirmed",
	() =>
		withSupervisor(({ harness, admission, supervisor }) =>
			Effect.gen(function* () {
				const runFiber = yield* startRun(supervisor, harness, dataRuntimeImports).pipe(
					Effect.forkScoped({ startImmediately: true }),
				);
				const data = yield* awaitConnection(harness, "user/data");
				const run = yield* Queue.take(data.nextRun);
				yield* harness.delayClose(data.generation);
				const interruption = yield* Fiber.interrupt(runFiber).pipe(
					Effect.forkScoped({ startImmediately: true }),
				);
				const cancel = yield* Queue.take(data.nextCancel);
				expect(cancel).toMatchObject({
					type: "cancel",
					handle: run.handle,
					generation: data.generation,
				});
				yield* TestClock.adjust("1999 millis");
				expect(data.finalized).toBe(false);
				expect(admission.snapshot().processes).toBe(2);
				yield* TestClock.adjust("1 millis");
				yield* Deferred.await(data.closeRequested);
				expect(data.finalized).toBe(false);
				expect(yield* Deferred.isDone(data.exitConfirmed)).toBe(false);
				expect(admission.snapshot().processes).toBe(2);
				expect(admission.snapshot().bytes).toBeGreaterThan(idleBytes);

				yield* harness.confirmClose(data.generation);
				yield* Fiber.join(interruption);
				expect(data.finalized).toBe(true);
				expect(admission.snapshot()).toMatchObject({ runs: 0, processes: 1, bytes: idleBytes });
			}),
		),
);

supervisorTest("probes unattributed crash candidates one at a time", () =>
	withSupervisor(({ harness, admission, supervisor }) =>
		Effect.gen(function* () {
			const principalA = makePrincipal([], "recovery-candidate-a");
			const principalB = makePrincipal([], "recovery-candidate-b");
			const principalThird = makePrincipal([], "recovery-fresh-third");
			const executionA = yield* randomUuid;
			const executionB = yield* randomUuid;
			const executionThird = yield* randomUuid;
			const inputA = { marker: "candidate-a", journal: { committed: "candidate-a" } };
			const inputB = { marker: "candidate-b", journal: { committed: "candidate-b" } };
			const inputThird = { marker: "fresh-third", journal: { committed: "fresh" } };
			const fiberA = yield* startRun(supervisor, harness, [], {
				principal: principalA,
				executionId: executionA,
				prepare: makePrepare(harness, inputA),
			}).pipe(Effect.forkScoped({ startImmediately: true }));
			const initial = getConnection(harness, "user/core");
			const runA = yield* Queue.take(initial.nextRun);
			const fiberB = yield* startRun(supervisor, harness, [], {
				principal: principalB,
				executionId: executionB,
				prepare: makePrepare(harness, inputB),
			}).pipe(Effect.forkScoped({ startImmediately: true }));
			const runB = yield* Queue.take(initial.nextRun);
			const candidateOne = runA.handle < runB.handle ? runA : runB;
			const candidateTwo = runA.handle < runB.handle ? runB : runA;
			const candidateOneFiber = runA.handle === candidateOne.handle ? fiberA : fiberB;
			const candidateTwoFiber = runA.handle === candidateTwo.handle ? fiberA : fiberB;
			const candidateOneInput = runA.handle === candidateOne.handle ? inputA : inputB;
			const candidateTwoInput = runA.handle === candidateTwo.handle ? inputA : inputB;

			yield* harness.emit(initial.generation, {
				type: "fatal",
				reason: "termination-ignored",
				generation: initial.generation,
				handle: "unregistered-original-handle",
			});
			yield* Deferred.await(initial.exitConfirmed);
			yield* TestClock.adjust("999 millis");
			expect(connectionsOf(harness, "user/core")).toHaveLength(1);
			yield* TestClock.adjust("1 millis");
			const probeConnection = yield* awaitConnection(harness, "user/core", initial.generation);
			const firstProbe = yield* Queue.take(probeConnection.nextRun);
			expect(firstProbe.handle).not.toBe(candidateOne.handle);
			expect(firstProbe.generation).toBe(probeConnection.generation);
			expect(firstProbe.input).toEqual(candidateOneInput);
			expect(firstProbe.module).toEqual(candidateOne.module);
			expect(runMarker(firstProbe)).toBe(runMarker(candidateOne));

			const thirdLeaseAcquired = yield* Deferred.make<void>();
			const thirdFiber = yield* startRun(supervisor, harness, [], {
				principal: principalThird,
				executionId: executionThird,
				leaseAcquired: thirdLeaseAcquired,
				prepare: makePrepare(harness, inputThird),
			}).pipe(Effect.forkScoped({ startImmediately: true }));
			yield* harness.complete(probeConnection, firstProbe);
			yield* Fiber.join(candidateOneFiber);
			yield* Deferred.await(thirdLeaseAcquired);
			const secondProbe = yield* Queue.take(probeConnection.nextRun);
			expect(secondProbe.handle).not.toBe(candidateTwo.handle);
			expect(secondProbe.input).toEqual(candidateTwoInput);
			expect(secondProbe.module).toEqual(candidateTwo.module);
			yield* Effect.yieldNow;
			expect(sentRunFrames(probeConnection)).toHaveLength(2);

			yield* harness.complete(probeConnection, secondProbe);
			yield* Fiber.join(candidateTwoFiber);
			const thirdRun = yield* Queue.take(probeConnection.nextRun);
			expect(runMarker(thirdRun)).toBe("fresh-third");
			expect(thirdRun.generation).toBe(probeConnection.generation);
			yield* harness.complete(probeConnection, thirdRun);
			yield* Fiber.join(thirdFiber);
			expect(harness.protectionEvents.filter((event) => event.type === "strike")).toEqual([]);
			expect(
				harness.recoveryCalls.filter(
					(call) =>
						call.operation === "collateral" &&
						(call.executionId === executionA || call.executionId === executionB),
				),
			).toHaveLength(2);
			expect(admission.snapshot().runs).toBe(0);
		}),
	),
);

supervisorTest("attributes an exclusive probe only to its crashing candidate", () =>
	withSupervisor(({ harness, admission, supervisor }) =>
		Effect.gen(function* () {
			const principalA = makePrincipal([], "exclusive-candidate-a");
			const principalB = makePrincipal([], "exclusive-candidate-b");
			const executionA = yield* randomUuid;
			const executionB = yield* randomUuid;
			const inputA = { marker: "candidate-a" };
			const inputB = { marker: "candidate-b" };
			const fiberA = yield* startRun(supervisor, harness, [], {
				principal: principalA,
				executionId: executionA,
				prepare: makePrepare(harness, inputA),
			}).pipe(Effect.forkScoped({ startImmediately: true }));
			const initial = getConnection(harness, "user/core");
			const runA = yield* Queue.take(initial.nextRun);
			const fiberB = yield* startRun(supervisor, harness, [], {
				principal: principalB,
				executionId: executionB,
				prepare: makePrepare(harness, inputB),
			}).pipe(Effect.forkScoped({ startImmediately: true }));
			const runB = yield* Queue.take(initial.nextRun);
			const candidateOne = runA.handle < runB.handle ? runA : runB;
			const candidateTwo = runA.handle < runB.handle ? runB : runA;
			const candidateOneFiber = runA.handle === candidateOne.handle ? fiberA : fiberB;
			const candidateTwoFiber = runA.handle === candidateTwo.handle ? fiberA : fiberB;
			const candidateOnePrincipal = runA.handle === candidateOne.handle ? principalA : principalB;
			const candidateTwoExecutionId = runA.handle === candidateTwo.handle ? executionA : executionB;
			const candidateTwoInput = runA.handle === candidateTwo.handle ? inputA : inputB;

			yield* harness.emit(initial.generation, {
				type: "fatal",
				reason: "termination-ignored",
				handle: "unknown-before-probe",
				generation: initial.generation,
			});
			yield* Deferred.await(initial.exitConfirmed);
			yield* TestClock.adjust("1 second");
			const probeConnection = yield* awaitConnection(harness, "user/core", initial.generation);
			const exclusiveProbe = yield* Queue.take(probeConnection.nextRun);
			expect(exclusiveProbe.input).toEqual(runA.handle === candidateOne.handle ? inputA : inputB);
			yield* harness.emit(probeConnection.generation, {
				type: "fatal",
				reason: "termination-ignored",
				generation: probeConnection.generation,
				handle: "unknown-during-exclusive-probe",
			});
			yield* Deferred.await(probeConnection.exitConfirmed);
			const attributedFailure = yield* Effect.flip(Fiber.join(candidateOneFiber));
			expect(attributedFailure).toMatchObject({ kind: "script-failure" });
			expect(sentRunFrames(probeConnection)).toHaveLength(1);
			const strikes = harness.protectionEvents.filter((event) => event.type === "strike");
			expect(strikes).toHaveLength(1);
			expect(strikes[0]?.principal.scriptId).toBe(candidateOnePrincipal.scriptId);

			const unrelatedPrincipal = makePrincipal(dataRuntimeImports, "unrelated-data-run");
			const unrelatedFiber = yield* startRun(supervisor, harness, dataRuntimeImports, {
				principal: unrelatedPrincipal,
				prepare: makePrepare(harness, { marker: "unrelated-data" }),
			}).pipe(Effect.forkScoped({ startImmediately: true }));
			const dataConnection = yield* awaitConnection(harness, "user/data");
			const unrelatedRun = yield* Queue.take(dataConnection.nextRun);
			expect(runMarker(unrelatedRun)).toBe("unrelated-data");
			yield* harness.complete(dataConnection, unrelatedRun);
			yield* Fiber.join(unrelatedFiber);

			yield* TestClock.adjust("1999 millis");
			expect(connectionsOf(harness, "user/core")).toHaveLength(2);
			expect(sentRunFrames(probeConnection)).toHaveLength(1);
			yield* TestClock.adjust("1 millis");
			const secondProbeConnection = yield* awaitConnection(
				harness,
				"user/core",
				probeConnection.generation,
			);
			expect(secondProbeConnection.connectedAt - probeConnection.connectedAt).toBe(2000);
			const secondProbe = yield* Queue.take(secondProbeConnection.nextRun);
			expect(secondProbe.input).toEqual(candidateTwoInput);
			expect(
				connectionsOf(harness, "user/core")
					.flatMap(sentRunFrames)
					.filter((frame) => runMarker(frame) === runMarker(candidateOne)),
			).toHaveLength(2);
			yield* harness.complete(secondProbeConnection, secondProbe);
			yield* Fiber.join(candidateTwoFiber);
			expect(
				harness.recoveryCalls.filter(
					(call) => call.operation === "collateral" && call.executionId === candidateTwoExecutionId,
				),
			).toHaveLength(1);
			expect(harness.protectionEvents.filter((event) => event.type === "strike")).toHaveLength(1);
			expect(admission.snapshot().runs).toBe(0);
		}),
	),
);

supervisorTest("preserves retry budgets and committed work in collateral recovery", () =>
	withSupervisor(({ harness, admission, supervisor }) =>
		Effect.gen(function* () {
			const victimPrincipal = makePrincipal([], `recovery-victim-${yield* randomUuid}`);
			const victimExecutionId = yield* randomUuid;
			const pinHash = sha256Hex(moduleSource);
			const victimInput = {
				marker: "collateral-victim",
				journal: { committedHostResult: "committed-host-operation" },
			};
			const victimFiber = yield* startRun(supervisor, harness, [], {
				pinHash,
				principal: victimPrincipal,
				executionId: victimExecutionId,
				prepare: makePrepare(harness, victimInput),
			}).pipe(Effect.forkScoped({ startImmediately: true }));
			let connection = getConnection(harness, "user/core");
			let victimRun = yield* Queue.take(connection.nextRun);
			let finalFailureAt = 0;
			expect(victimRun.input).toEqual(victimInput);

			const startCulprit = (generation: RecordedConnection, index: number) =>
				Effect.gen(function* () {
					const principal = makePrincipal([], `collateral-culprit-${index}`);
					const fiber = yield* startRun(supervisor, harness, [], {
						principal,
						prepare: makePrepare(harness, { marker: `culprit-${index}` }),
					}).pipe(Effect.forkScoped({ startImmediately: true }));
					const run = yield* Queue.take(generation.nextRun);
					return { run, fiber, principal };
				});
			let culprit = yield* startCulprit(connection, 1);
			yield* harness.emit(connection.generation, yield* committedHostCall(victimRun, 1));
			const committedReply = yield* Queue.take(connection.nextHostResult);
			expect(committedReply).toMatchObject({
				type: "hostResult",
				handle: victimRun.handle,
				result: { status: "success" },
			});
			expect(harness.hostDispatches).toHaveLength(1);

			for (const index of [0, 1, 2, 3]) {
				const failureAt = yield* Clock.currentTimeMillis;
				yield* harness.emit(connection.generation, {
					type: "fatal",
					handle: culprit.run.handle,
					reason: "termination-ignored",
					generation: connection.generation,
				});
				yield* Deferred.await(connection.exitConfirmed);
				const culpritFailure = yield* Effect.flip(Fiber.join(culprit.fiber));
				expect(culpritFailure).toMatchObject({ kind: "script-failure" });
				expect(harness.protectionEvents.filter((event) => event.type === "strike")).toHaveLength(
					index + 1,
				);
				expect(harness.hostDispatches).toHaveLength(1);

				const collateral = yield* awaitRecoveryCall(
					harness,
					(call) =>
						call.executionId === victimExecutionId &&
						call.instance === userCoreInstance &&
						call.pinHash === pinHash &&
						call.operation === "collateral" &&
						call.recoveries === Math.min(index + 1, 3) &&
						call.suspended === (index === 3),
				);
				expect(collateral.suspended).toBe(index === 3);
				if (index === 3) {
					finalFailureAt = failureAt;
					const victimFailure = yield* Effect.flip(Fiber.join(victimFiber));
					expect(victimFailure).toMatchObject({
						instance: userCoreInstance,
						_tag: "SidecarRecoverySuspended",
					});
					break;
				}

				if (index === 0) {
					yield* TestClock.adjust("1 second");
				}
				if (index === 1) {
					yield* TestClock.adjust("2 seconds");
				}
				if (index === 2) {
					yield* TestClock.adjust("4 seconds");
				}
				connection = yield* awaitConnection(harness, "user/core", connection.generation);
				const expectedDelay = [1_000, 2_000, 4_000][index];
				assert(expectedDelay !== undefined);
				expect(connection.connectedAt - failureAt).toBe(expectedDelay);
				victimRun = yield* Queue.take(connection.nextRun);
				expect(victimRun.input).toEqual(victimInput);
				expect(victimRun.module).toEqual({ sha256: pinHash, source: moduleSource });
				culprit = yield* startCulprit(connection, index + 2);
			}

			expect(
				harness.recoveryCalls.filter(
					(call) => call.executionId === victimExecutionId && call.operation === "collateral",
				),
			).toHaveLength(4);
			expect(
				harness.recoveryCalls
					.filter(
						(call) => call.executionId === victimExecutionId && call.operation === "collateral",
					)
					.map((call) => [call.recoveries, call.suspended]),
			).toEqual([
				[1, false],
				[2, false],
				[3, false],
				[3, true],
			]);
			expect(admission.snapshot().runs).toBe(0);
			const victimInputsBeforeHealth = harness.prepareInputs
				.filter((prepared) => inputMarker(prepared.input) === "collateral-victim")
				.map((prepared) => prepared.input);
			expect(victimInputsBeforeHealth).toEqual(Array.from({ length: 4 }, () => victimInput));
			expect(harness.hostDispatches).toHaveLength(1);

			const suspendedLeaseAcquired = yield* Deferred.make<void>();
			const suspendedFiber = yield* startRun(supervisor, harness, [], {
				pinHash,
				principal: victimPrincipal,
				executionId: victimExecutionId,
				leaseAcquired: suspendedLeaseAcquired,
				prepare: makePrepare(harness, victimInput),
			}).pipe(Effect.forkScoped({ startImmediately: true }));
			yield* Deferred.await(suspendedLeaseAcquired);
			yield* awaitRecoveryCall(
				harness,
				(call) =>
					call.executionId === victimExecutionId && call.operation === "read" && call.suspended,
			);
			yield* TestClock.adjust("8 seconds");
			const healthyConnection = yield* awaitConnection(harness, "user/core", connection.generation);
			expect(healthyConnection.connectedAt - finalFailureAt).toBe(8000);
			const stillSuspended = yield* Effect.flip(Fiber.join(suspendedFiber));
			expect(stillSuspended).toMatchObject({ _tag: "SidecarRecoverySuspended" });
			expect(sentRunFrames(healthyConnection)).toEqual([]);
			expect(
				harness.recoveryCalls.filter(
					(call) => call.executionId === victimExecutionId && call.operation === "resume",
				),
			).toHaveLength(0);

			const replayBeforeHealth = yield* startRun(supervisor, harness, [], {
				pinHash,
				principal: victimPrincipal,
				executionId: victimExecutionId,
				prepare: makePrepare(harness, victimInput),
			}).pipe(Effect.forkScoped({ startImmediately: true }));
			const stillSuspendedAgain = yield* Effect.flip(Fiber.join(replayBeforeHealth));
			expect(stillSuspendedAgain).toMatchObject({ _tag: "SidecarRecoverySuspended" });
			expect(sentRunFrames(healthyConnection)).toEqual([]);

			yield* TestClock.adjust("60 seconds");
			yield* Deferred.await(healthyConnection.exitConfirmed);
			const resumedFiber = yield* startRun(supervisor, harness, [], {
				pinHash,
				principal: victimPrincipal,
				executionId: victimExecutionId,
				prepare: makePrepare(harness, victimInput),
			}).pipe(Effect.forkScoped({ startImmediately: true }));
			const resumedState = yield* awaitRecoveryCall(
				harness,
				(call) => call.executionId === victimExecutionId && call.operation === "resume",
			);
			expect(resumedState).toMatchObject({ recoveries: 3, suspended: false });
			expect(resumedState.healthyEpoch).toBeTruthy();
			const resumedConnection = yield* awaitConnection(
				harness,
				"user/core",
				healthyConnection.generation,
			);
			const resumedRun = yield* Queue.take(resumedConnection.nextRun);
			expect(resumedRun.input).toEqual(victimInput);
			expect(resumedRun.module).toEqual({ sha256: pinHash, source: moduleSource });
			yield* harness.complete(resumedConnection, resumedRun);
			const completed = yield* Fiber.join(resumedFiber);
			expect(completed.recovery).toEqual({
				pinHash,
				instance: userCoreInstance,
				executionId: victimExecutionId,
			});
			const victimInputs = harness.prepareInputs
				.filter(
					(prepared) =>
						typeof prepared.input === "object" &&
						prepared.input !== null &&
						Reflect.get(prepared.input, "marker") === "collateral-victim",
				)
				.map((prepared) => prepared.input);
			expect(victimInputs).toEqual(Array.from({ length: 5 }, () => victimInput));
			expect(harness.hostDispatches).toHaveLength(1);
		}),
	),
);

supervisorTest("bounds all tiers, grants, and recovery with global admission", () =>
	withSupervisor(({ harness, admission, supervisor }) =>
		Effect.gen(function* () {
			const completed = new Set<string>();
			const outstanding = () =>
				harness.connections.flatMap(sentRunFrames).filter((run) => !completed.has(run.handle))
					.length;
			const finish = (connection: RecordedConnection, run: RunFrame) =>
				harness.complete(connection, run).pipe(
					Effect.andThen(
						Effect.sync(() => {
							completed.add(run.handle);
						}),
					),
				);
			const granted = makePrincipal(dataRuntimeImports, "user-granted-data");
			const grantedFiber = yield* startRun(supervisor, harness, [], {
				principal: {
					...granted,
					metadata: { ...granted.metadata, capabilities: ["artifact-read", "scratch"] },
				},
			}).pipe(Effect.forkScoped({ startImmediately: true }));
			const data = yield* awaitConnection(harness, "user/data");
			const grantedRun = yield* Queue.take(data.nextRun);
			const fullFiber = yield* startRun(supervisor, harness, [], {
				principal: makePrincipal(["@ryot-io/plugin-backend-sdk/youtubei"], "system-full"),
			}).pipe(Effect.forkScoped({ startImmediately: true }));
			const full = yield* awaitConnection(harness, "system/full");
			const fullRun = yield* Queue.take(full.nextRun);
			expect(outstanding()).toBe(2);

			const userCoreAdmitted = yield* Deferred.make<void>();
			const systemCoreAdmitted = yield* Deferred.make<void>();
			const userCoreFiber = yield* startRun(supervisor, harness, [], {
				leaseAcquired: userCoreAdmitted,
				principal: makePrincipal([], "user-core"),
			}).pipe(Effect.forkScoped({ startImmediately: true }));
			const systemCoreFiber = yield* startRun(supervisor, harness, [], {
				leaseAcquired: systemCoreAdmitted,
				principal: makePrincipal([], "system-core"),
			}).pipe(Effect.forkScoped({ startImmediately: true }));
			yield* Effect.yieldNow;
			expect(admission.snapshot()).toMatchObject({ runs: 2, waiting: 2 });

			yield* harness.emit(data.generation, {
				type: "fatal",
				generation: data.generation,
				reason: "termination-ignored",
				handle: "unregistered-crash-handle",
			});
			yield* Deferred.await(data.exitConfirmed);
			completed.add(grantedRun.handle);
			yield* TestClock.adjust("1 second");
			const probeConnection = yield* awaitConnection(harness, "user/data", data.generation);
			const probe = yield* Queue.take(probeConnection.nextRun);
			expect(outstanding()).toBe(2);
			expect(admission.snapshot()).toMatchObject({ runs: 2, waiting: 2 });
			expect(yield* Deferred.isDone(userCoreAdmitted)).toBe(false);
			expect(yield* Deferred.isDone(systemCoreAdmitted)).toBe(false);

			yield* finish(probeConnection, probe);
			yield* Fiber.join(grantedFiber);
			yield* Deferred.await(userCoreAdmitted);
			const userCore = getConnection(harness, "user/core");
			const userCoreRun = yield* Queue.take(userCore.nextRun);
			expect(outstanding()).toBe(2);
			expect(yield* Deferred.isDone(systemCoreAdmitted)).toBe(false);

			yield* finish(full, fullRun);
			yield* Fiber.join(fullFiber);
			yield* Deferred.await(systemCoreAdmitted);
			const systemCore = getConnection(harness, "system/core");
			const systemCoreRun = yield* Queue.take(systemCore.nextRun);
			expect(outstanding()).toBe(2);

			yield* finish(userCore, userCoreRun);
			yield* finish(systemCore, systemCoreRun);
			yield* Fiber.join(userCoreFiber);
			yield* Fiber.join(systemCoreFiber);
			expect(outstanding()).toBe(0);
			expect(supervisor.snapshot().maxActiveExecutions).toBe(2);
		}),
	).pipe(
		Effect.provideService(SandboxExecutionAuthority, {
			resolve: (principal: SandboxPrincipal) =>
				Effect.succeed(principal.scriptId.startsWith("system-") ? "system" : "user"),
		}),
	),
);

const inlineBatch = (run: RunFrame, seq: number, index: number) =>
	hostCallFrame({
		seq,
		handle: run.handle,
		name: "inlineBatch",
		generation: run.generation,
		args: {
			requests: [
				{
					index,
					kind: "host",
					name: "getCachedValue",
					args: { args: ["key"], capability: "getCachedValue" },
				},
			],
		},
	});

supervisorTest(
	"pauses only script time during inline settlement with ceilings and a backstop",
	() =>
		withSupervisor(({ harness, supervisor }) =>
			Effect.gen(function* () {
				const gate = yield* SandboxHostCallGate.make;
				const parentSpan = yield* Effect.currentSpan;
				const releaseOrdinary = yield* Deferred.make<void>();
				const settlements = yield* Queue.unbounded<Deferred.Deferred<void>>();
				const registrations: Array<SandboxHostCallGateRegistration> = [];
				const input: SandboxRunInput = {
					context: {},
					compiledFormat: 1,
					lane: "background",
					compiledCode: moduleSource,
					executionId: "inline-budget",
					startedAt: "2026-01-01T00:00:00.000Z",
					replayJournal: yield* memoryPinnedJournal([]),
					workflowExecutionId: "inline-budget-workflow",
					principal: {
						...makePrincipal([], "inline-budget"),
						metadata: { kind: "workflow", runtimeImports: [], capabilities: ["getCachedValue"] },
					},
					inlineDurableHost: {
						capabilities: ["getCachedValue"],
						settle: (requests) =>
							Effect.gen(function* () {
								const release = yield* Deferred.make<void>();
								yield* Queue.offer(settlements, release);
								yield* Deferred.await(release);
								return requests.map(() => ({ value: null, state: "success" as const }));
							}),
					},
				};
				const prepare: SandboxSidecarRun["prepare"] = (identity) =>
					Effect.gen(function* () {
						const registration = yield* gate
							.register({
								...identity,
								input,
								parentSpan,
								apiFunctions: {
									getCachedValue: () =>
										Deferred.await(releaseOrdinary).pipe(Effect.as(hostSuccess(null))),
								},
								files: {
									harvest: () => Effect.succeed(null),
									scratchWrite: () => Effect.die("Unexpected scratch write"),
									artifactReadRange: () => Effect.die("Unexpected artifact read"),
									filesystem: { scratch: false, artifact: false, namedArtifacts: [] },
								},
							})
							.pipe(Effect.orDie);
						registrations.push(registration);
						return {
							input: null,
							gate: registration,
							finish: () => Effect.void,
							module: { source: moduleSource, sha256: sha256Hex(moduleSource) },
						};
					});
				const runFiber = yield* startRun(supervisor, harness, [], {
					prepare,
					lane: "background",
					principal: input.principal,
				}).pipe(Effect.forkScoped({ startImmediately: true }));
				const connection = getConnection(harness, "user/core");
				const run = yield* Queue.take(connection.nextRun);
				const registration = registrations[0];
				assert(registration !== undefined);
				expect(run.limits.deadlineMs).toBe(30_000);

				const ordinaryCall = yield* Schema.decodeEffect(SidecarHostCallFrame)({
					seq: 1,
					type: "hostCall",
					handle: run.handle,
					name: "getCachedValue",
					generation: run.generation,
					args: yield* hostCallArgs({ args: ["key"] }),
				});
				yield* harness.emit(run.generation, ordinaryCall);
				yield* TestClock.adjust("4 seconds");
				expect(yield* registration.scriptBudget).toEqual({ settledMs: 0, remainingMs: 26_000 });
				yield* Deferred.succeed(releaseOrdinary, undefined);
				expect(yield* Queue.take(connection.nextHostResult)).toMatchObject({ seq: 1 });

				yield* harness.emit(run.generation, yield* inlineBatch(run, 2, 0));
				const firstSettlement = yield* Queue.take(settlements);
				yield* TestClock.adjust("5 seconds");
				expect(yield* registration.scriptBudget).toEqual({ settledMs: 0, remainingMs: 26_000 });
				yield* Deferred.succeed(firstSettlement, undefined);
				expect(yield* Queue.take(connection.nextHostResult)).toMatchObject({
					seq: 2,
					result: { status: "success", value: { results: [{ value: null, state: "success" }] } },
				});
				expect(yield* registration.scriptBudget).toEqual({ settledMs: 5_000, remainingMs: 26_000 });

				yield* harness.emit(run.generation, yield* inlineBatch(run, 3, 1));
				yield* Queue.take(settlements);
				yield* TestClock.adjust("28 seconds");
				expect(yield* Queue.take(connection.nextHostResult)).toMatchObject({
					seq: 3,
					result: { status: "success", value: { defer: true } },
				});
				expect(yield* registration.scriptBudget).toEqual({
					settledMs: 33_000,
					remainingMs: 26_000,
				});

				for (let index = 0; index < 9; index++) {
					yield* harness.emit(run.generation, yield* inlineBatch(run, 4 + index, 1 + index));
					const settlement = yield* Queue.take(settlements);
					yield* TestClock.adjust("27 seconds");
					yield* Deferred.succeed(settlement, undefined);
					expect(yield* Queue.take(connection.nextHostResult)).toMatchObject({ seq: 4 + index });
				}
				expect(yield* registration.scriptBudget).toEqual({
					settledMs: 276_000,
					remainingMs: 26_000,
				});
				yield* harness.emit(run.generation, yield* inlineBatch(run, 13, 10));
				const lastSettlement = yield* Queue.take(settlements);
				yield* TestClock.adjust("19 seconds");
				yield* Deferred.succeed(lastSettlement, undefined);
				expect(yield* Queue.take(connection.nextHostResult)).toMatchObject({ seq: 13 });
				expect(connection.sent.filter((frame) => frame.type === "cancel")).toEqual([]);
				yield* TestClock.adjust("1 second");
				expect(yield* Queue.take(connection.nextCancel)).toMatchObject({ handle: run.handle });
				expect(yield* registration.scriptBudget).toEqual({
					settledMs: 295_000,
					remainingMs: 25_000,
				});
				yield* harness.emit(run.generation, {
					seq: 0,
					type: "done",
					handle: run.handle,
					generation: run.generation,
					outcome: { status: "cancelled" },
					console: { entries: [], truncated: false },
					usage: { cpuWaitMs: 0, heapBytes: 0, externalBytes: 0 },
				});
				expect((yield* Fiber.join(runFiber)).done.outcome).toEqual({ status: "cancelled" });
				expect(connection.finalized).toBe(false);
			}),
		).pipe(Effect.withSpan("sandbox.supervisor.inline-budget-test")),
);

supervisorTest("admits honest maximum concurrency under per-handle bounds", () =>
	withSupervisor(({ harness, supervisor }) =>
		Effect.gen(function* () {
			const gate = yield* SandboxHostCallGate.make;
			const parentSpan = yield* Effect.currentSpan;
			const release = yield* Deferred.make<void>();
			const input: SandboxRunInput = {
				context: {},
				compiledFormat: 1,
				lane: "interactive",
				compiledCode: moduleSource,
				executionId: "pending-bound",
				startedAt: "2026-01-01T00:00:00.000Z",
				replayJournal: yield* memoryPinnedJournal([]),
				workflowExecutionId: "pending-bound-workflow",
				principal: {
					...makePrincipal([], "pending-bound"),
					metadata: { kind: "workflow", runtimeImports: [], capabilities: ["getCachedValue"] },
				},
				inlineDurableHost: {
					capabilities: ["getCachedValue"],
					settle: (requests) =>
						Deferred.await(release).pipe(
							Effect.as(requests.map(() => ({ value: null, state: "success" as const }))),
						),
				},
			};
			const prepare: SandboxSidecarRun["prepare"] = (identity) =>
				Effect.gen(function* () {
					const registration = yield* gate
						.register({
							...identity,
							input,
							parentSpan,
							apiFunctions: {
								getCachedValue: () => Deferred.await(release).pipe(Effect.as(hostSuccess(null))),
							},
							files: {
								harvest: () => Effect.succeed(null),
								scratchWrite: () => Effect.die("Unexpected scratch write"),
								artifactReadRange: () => Effect.die("Unexpected artifact read"),
								filesystem: { scratch: false, artifact: false, namedArtifacts: [] },
							},
						})
						.pipe(Effect.orDie);
					return {
						input: null,
						gate: registration,
						finish: () => Effect.void,
						module: { source: moduleSource, sha256: sha256Hex(moduleSource) },
					};
				});
			const runFiber = yield* startRun(supervisor, harness, [], {
				prepare,
				principal: input.principal,
			}).pipe(Effect.forkScoped({ startImmediately: true }));
			const connection = getConnection(harness, "user/core");
			const run = yield* Queue.take(connection.nextRun);
			const call = (seq: number) =>
				hostCallFrame({
					seq,
					args: ["key"],
					handle: run.handle,
					name: "getCachedValue",
					generation: run.generation,
				});
			for (let seq = 1; seq <= SANDBOX_LIMITS.bridge.concurrentHostCalls; seq++) {
				yield* harness.emit(run.generation, yield* call(seq));
			}
			yield* harness.emit(run.generation, yield* inlineBatch(run, 5, 0));
			yield* TestClock.adjust("1 second");
			expect(connection.sent.filter((frame) => frame.type === "cancel")).toEqual([]);

			yield* harness.emit(run.generation, yield* call(6));
			expect(yield* Queue.take(connection.nextCancel)).toMatchObject({ handle: run.handle });
			yield* harness.emit(run.generation, {
				seq: 0,
				type: "done",
				handle: run.handle,
				generation: run.generation,
				outcome: { status: "cancelled" },
				console: { entries: [], truncated: false },
				usage: { cpuWaitMs: 0, heapBytes: 0, externalBytes: 0 },
			});
			const failure = yield* Effect.flip(Fiber.join(runFiber));
			expect(failure.message).toBe("Sandbox sidecar returned an invalid execution payload");
			expect(connection.finalized).toBe(false);
		}),
	).pipe(Effect.withSpan("sandbox.supervisor.pending-bound-test")),
);

const exitedBefore = (harness: HarnessService, exited: number, connected: number) =>
	harness.events.findIndex(
		(event) => event.type === "exit-confirmed" && event.generation === exited,
	) <
	harness.events.findIndex((event) => event.type === "connect" && event.generation === connected);

supervisorTest("places each owner's user-trust runs in a process of its own", () =>
	withSupervisor(({ harness, supervisor }) =>
		Effect.gen(function* () {
			const start = (principal: SandboxPrincipal) =>
				startRun(supervisor, harness, [], { principal }).pipe(
					Effect.forkScoped({ startImmediately: true }),
				);
			const ownerFiber = yield* start(makePrincipal([], "owner-first"));
			const owner = yield* awaitConnection(harness, "user/core");
			const ownerRun = yield* Queue.take(owner.nextRun);
			const otherFiber = yield* start(makePrincipal([], "other-owner", otherUserId));
			const other = yield* awaitConnection(harness, "user/core", owner.generation);
			const otherRun = yield* Queue.take(other.nextRun);
			yield* TestClock.adjust("1 second");
			expect(
				(yield* Metric.snapshot).find(
					(metric) =>
						metric.id === "ryot.sandbox.sidecar.outstanding_runs" &&
						metric.attributes?.["trust"] === "user" &&
						metric.attributes["snapshot"] === "core",
				)?.state,
			).toMatchObject({ value: 2 });
			yield* harness.complete(owner, ownerRun);
			yield* Fiber.join(ownerFiber);

			const repeatFiber = yield* start(makePrincipal([], "owner-second"));
			yield* harness.complete(owner, yield* Queue.take(owner.nextRun));
			yield* Fiber.join(repeatFiber);
			yield* harness.complete(other, otherRun);
			yield* Fiber.join(otherFiber);

			const system = getConnection(harness, "system/core");
			for (const subject of [userId, otherUserId]) {
				const fiber = yield* start(
					makeUserPrincipal({
						subject: makeUserSubject(subject),
						contentHash: sha256Hex(moduleSource),
						scriptId: SandboxScriptId.make(`system-${subject}`),
						metadata: { kind: "operation", runtimeImports: [] },
					}),
				);
				yield* harness.complete(system, yield* Queue.take(system.nextRun));
				yield* Fiber.join(fiber);
			}
			expect(connectionsOf(harness, "user/core")).toEqual([owner, other]);
			expect(harness.connections).toHaveLength(3);
			expect(
				harness.prepareInputs.map(({ instance, generation }) => [instance, generation]),
			).toEqual([
				[userCoreInstance, owner.generation],
				[`user/${otherUserId}/core`, other.generation],
				[userCoreInstance, owner.generation],
				["system/core", system.generation],
				["system/core", system.generation],
			]);
		}),
	).pipe(
		Effect.provideService(SandboxExecutionAuthority, {
			resolve: (principal) => Effect.succeed(principal.pluginRevision === null ? "system" : "user"),
		}),
		Effect.provideService(Metric.MetricRegistry, new Map()),
	),
);

supervisorTest("dispatches host calls only for runs admitted to the sending process", () =>
	withSupervisor(({ harness, supervisor }) =>
		Effect.gen(function* () {
			const ownerFiber = yield* startRun(supervisor, harness, [], {
				principal: makePrincipal([], "bound-owner"),
			}).pipe(Effect.forkScoped({ startImmediately: true }));
			const owner = yield* awaitConnection(harness, "user/core");
			const ownerRun = yield* Queue.take(owner.nextRun);
			const otherFiber = yield* startRun(supervisor, harness, [], {
				principal: makePrincipal([], "bound-other", otherUserId),
			}).pipe(Effect.forkScoped({ startImmediately: true }));
			const other = yield* awaitConnection(harness, "user/core", owner.generation);
			const otherRun = yield* Queue.take(other.nextRun);

			yield* harness.emit(
				other.generation,
				yield* hostCallFrame({
					seq: 1,
					args: { args: [] },
					name: "committedAction",
					handle: ownerRun.handle,
					generation: other.generation,
				}),
			);
			yield* harness.emit(other.generation, yield* committedHostCall(otherRun, 1));
			expect(yield* Queue.take(other.nextHostResult)).toMatchObject({ handle: otherRun.handle });
			expect(harness.hostDispatches.map((dispatch) => dispatch.handle)).toEqual([otherRun.handle]);
			expect(owner.sent.filter((frame) => frame.type === "hostResult")).toEqual([]);

			yield* harness.complete(owner, ownerRun);
			yield* harness.complete(other, otherRun);
			yield* Fiber.join(ownerFiber);
			yield* Fiber.join(otherFiber);
		}),
	),
);

supervisorTest("contains a crash and its restart backoff to the crashing owner", () =>
	withSupervisor(({ harness, supervisor }) =>
		Effect.gen(function* () {
			const run = (owner: UserId) =>
				startRun(supervisor, harness, [], {
					principal: makePrincipal([], "shared-plugin", owner),
				}).pipe(Effect.forkScoped({ startImmediately: true }));
			const ownerFiber = yield* run(userId);
			const owner = yield* awaitConnection(harness, "user/core");
			const ownerRun = yield* Queue.take(owner.nextRun);
			const otherFiber = yield* run(otherUserId);
			const other = yield* awaitConnection(harness, "user/core", owner.generation);
			const otherRun = yield* Queue.take(other.nextRun);

			yield* harness.emit(owner.generation, {
				type: "fatal",
				handle: ownerRun.handle,
				generation: owner.generation,
				reason: "termination-ignored",
			});
			yield* Deferred.await(owner.exitConfirmed);
			expect(yield* Effect.flip(Fiber.join(ownerFiber))).toMatchObject({ kind: "script-failure" });
			expect(
				harness.protectionEvents
					.filter((event) => event.type === "strike")
					.map((event) => sandboxSubjectUserId(event.principal.subject)),
			).toEqual([userId]);
			expect(other.finalized).toBe(false);
			yield* harness.complete(other, otherRun);
			expect((yield* Fiber.join(otherFiber)).recovery).toBeUndefined();

			const retryFiber = yield* run(userId);
			const otherAgainFiber = yield* run(otherUserId);
			yield* harness.complete(other, yield* Queue.take(other.nextRun));
			yield* Fiber.join(otherAgainFiber);
			expect(connectionsOf(harness, "user/core")).toHaveLength(2);
			yield* TestClock.adjust("1 second");
			const replacement = yield* awaitConnection(harness, "user/core", other.generation);
			yield* harness.complete(replacement, yield* Queue.take(replacement.nextRun));
			yield* Fiber.join(retryFiber);
			expect(
				harness.prepareInputs.map(({ instance, generation }) => [instance, generation]),
			).toEqual([
				[userCoreInstance, owner.generation],
				[`user/${otherUserId}/core`, other.generation],
				[`user/${otherUserId}/core`, other.generation],
				[userCoreInstance, replacement.generation],
			]);
		}),
	),
);

supervisorTest("refuses a user-trust run with no owner before admission", () =>
	withSupervisor(({ harness, admission, supervisor }) =>
		Effect.gen(function* () {
			const failure = yield* Effect.flip(
				startRun(supervisor, harness, [], {
					principal: { ...makePrincipal([], "ownerless"), pluginRevision: null },
				}),
			);
			expect(failure).toMatchObject({
				kind: "invalid-input",
				message: "Sandbox user execution has no owner",
			});
			expect(harness.protectionEvents).toEqual([]);
			expect(admission.snapshot().reservations).toBe(0);
		}),
	),
);

supervisorTest(
	"keeps a suspended owner's process until it proves healthy under memory pressure",
	() =>
		Effect.gen(function* () {
			const config = { ...(yield* SandboxHostConfig), plan: slotPlan(1100) };
			const admission = yield* SandboxSidecarAdmission.make.pipe(
				Effect.provideService(SandboxHostConfig, config),
			);
			yield* withSupervisor(({ harness, supervisor }) =>
				Effect.gen(function* () {
					const pinHash = sha256Hex(moduleSource);
					const executionId = yield* randomUuid;
					const suspendedRun = startRun(supervisor, harness, [], { pinHash, executionId });
					recoveryStateFor(harness, executionId, userCoreInstance, pinHash).suspended = true;
					expect(yield* Effect.flip(suspendedRun)).toMatchObject({
						_tag: "SidecarRecoverySuspended",
					});
					const suspended = yield* awaitConnection(harness, "user/core");
					const latestGeneration = () =>
						Math.max(...harness.connections.map(({ generation }) => generation));
					const idleRun = Effect.fnUntraced(function* (owner: UserId) {
						const latest = latestGeneration();
						const fiber = yield* startRun(supervisor, harness, [], {
							principal: makePrincipal([], "pressure", owner),
						}).pipe(Effect.forkScoped({ startImmediately: true }));
						const connection = yield* awaitConnection(harness, "user/core", latest);
						yield* harness.complete(connection, yield* Queue.take(connection.nextRun));
						yield* Fiber.join(fiber);
						return connection;
					});
					yield* TestClock.adjust("1 second");
					const other = yield* idleRun(otherUserId);
					yield* idleRun(UserId.make("third-user"));
					expect(other.finalized).toBe(true);
					expect(suspended.finalized).toBe(false);

					yield* TestClock.adjust("59 seconds");
					yield* Deferred.await(suspended.exitConfirmed);
					const latest = latestGeneration();
					const resumedFiber = yield* startRun(supervisor, harness, [], {
						pinHash,
						executionId,
					}).pipe(Effect.forkScoped({ startImmediately: true }));
					expect(
						yield* awaitRecoveryCall(
							harness,
							(call) => call.executionId === executionId && call.operation === "resume",
						),
					).toMatchObject({ suspended: false });
					const resumed = yield* awaitConnection(harness, "user/core", latest);
					yield* harness.complete(resumed, yield* Queue.take(resumed.nextRun));
					yield* Fiber.join(resumedFiber);
				}),
			).pipe(
				Effect.provideService(SandboxSidecarAdmission, admission),
				Effect.provideService(SandboxHostConfig, config),
			);
		}),
);

supervisorTest(
	"reclaims the least recently active idle process when a slot's bytes do not fit",
	() =>
		Effect.gen(function* () {
			const config = { ...(yield* SandboxHostConfig), plan: slotPlan(1100) };
			const admission = yield* SandboxSidecarAdmission.make.pipe(
				Effect.provideService(SandboxHostConfig, config),
			);
			yield* withSupervisor(({ harness, supervisor }) =>
				Effect.gen(function* () {
					const idleRun = Effect.fnUntraced(function* (
						runtimeImports: ReadonlyArray<string>,
						instance: string,
					) {
						const fiber = yield* startRun(supervisor, harness, runtimeImports).pipe(
							Effect.forkScoped({ startImmediately: true }),
						);
						const connection = yield* awaitConnection(harness, instance);
						yield* harness.complete(connection, yield* Queue.take(connection.nextRun));
						yield* Fiber.join(fiber);
						yield* TestClock.adjust("1 second");
						return connection;
					});
					const data = yield* idleRun(dataRuntimeImports, "user/data");
					const full = yield* idleRun(["@ryot-io/plugin-backend-sdk/youtubei"], "user/full");
					expect(admission.snapshot()).toMatchObject({ runs: 0, processes: 3 });
					expect(data.finalized).toBe(false);

					const coreFiber = yield* startRun(supervisor, harness).pipe(
						Effect.forkScoped({ startImmediately: true }),
					);
					const core = yield* awaitConnection(harness, "user/core");
					expect(data.finalized).toBe(true);
					expect(full.finalized).toBe(false);
					expect(exitedBefore(harness, data.generation, core.generation)).toBe(true);
					yield* harness.complete(core, yield* Queue.take(core.nextRun));
					yield* Fiber.join(coreFiber);
				}),
			).pipe(
				Effect.provideService(SandboxSidecarAdmission, admission),
				Effect.provideService(SandboxHostConfig, config),
			);
		}),
);

supervisorTest("reuses the disposed isolate reservation on done decode", () =>
	withSupervisor(({ harness, admission, supervisor }) =>
		Effect.gen(function* () {
			const finished: Array<ReturnType<typeof admission.snapshot>> = [];
			const releaseHost = yield* Deferred.make<void>();
			const prepare: SandboxSidecarRun["prepare"] = (identity) =>
				makePrepare(harness)(identity).pipe(
					Effect.map((prepared) => ({
						...prepared,
						finish: () =>
							Effect.sync(() => {
								finished.push(admission.snapshot());
							}),
						gate: {
							...prepared.gate,
							dispatch: (frame, deliver) =>
								Deferred.await(releaseHost).pipe(
									Effect.andThen(prepared.gate.dispatch(frame, deliver)),
								),
						},
					})),
				);
			const fiber = yield* startRun(supervisor, harness, [], { prepare }).pipe(
				Effect.forkScoped({ startImmediately: true }),
			);
			const [core] = connectionsOf(harness, "user/core");
			assert(core !== undefined);
			const run = yield* Queue.take(core.nextRun);
			const running = admission.snapshot();
			expect(running.runs).toBe(1);
			yield* harness.emit(core.generation, yield* committedHostCall(run, 1));
			yield* harness.complete(core, run);
			yield* Fiber.join(fiber);
			expect(finished).toEqual([running]);
			yield* Deferred.succeed(releaseHost, undefined);
		}),
	),
);

supervisorTest("requires explicit opt-in when the sidecar reports seccomp alone", () =>
	Effect.gen(function* () {
		const harness = yield* SupervisorTestHarness;
		const fallback = withReadyFrame(harness, (frame) => ({ ...frame, seccompOnly: true }));
		const rejected = yield* Effect.scoped(Effect.flip(fallback(SandboxSidecarSupervisor.make)));
		expect(rejected).toMatchObject({ message: "Sandbox sidecar startup failed" });
		const config = yield* SandboxHostConfig;
		yield* withSupervisor(() => Effect.void).pipe(
			fallback,
			Effect.provideService(SandboxHostConfig, { ...config, allowMissingLandlock: true }),
		);
		expect(harness.connections.map(({ settings }) => settings.allowMissingLandlock)).toEqual([
			false,
			true,
		]);
	}),
);

supervisorTest("includes near-heap-limit headroom in the isolate reservation", () =>
	Effect.gen(function* () {
		const harness = yield* SupervisorTestHarness;
		const admission = yield* SandboxSidecarAdmission;
		const isolateBytes =
			SANDBOX_LIMITS.isolate.heapBytes +
			SANDBOX_LIMITS.isolate.externalBytes +
			SANDBOX_LIMITS.sidecar.heapHeadroomBytes;
		const runScope = yield* Scope.make();
		yield* admission.reserveRun("system/core", "interactive").pipe(Scope.provide(runScope));
		expect(admission.snapshot().bytes - idleBytes).toBeGreaterThan(isolateBytes);
		yield* Scope.close(runScope, Exit.void);

		yield* withSupervisor(() => Effect.void);
		const memoryBudget = (yield* SandboxHostConfig).plan.slots * (isolateBytes + 4 * MiB);
		expect(harness.connections.map((connection) => connection.settings)).toMatchObject([
			{ memoryBudget, maxRss: SANDBOX_LIMITS.sidecar.rssOverheadBytes + memoryBudget },
		]);

		const overreporting = withReadyFrame(harness, (frame) => ({
			...frame,
			heapHeadroomBytes: SANDBOX_LIMITS.sidecar.heapHeadroomBytes + 1,
		}));
		const rejected = yield* Effect.scoped(
			Effect.flip(overreporting(SandboxSidecarSupervisor.make)),
		);
		expect(rejected).toMatchObject({ message: "Sandbox sidecar startup failed" });
		expect(admission.snapshot()).toMatchObject({ processes: 0, bytes: idleBytes });
	}),
);
