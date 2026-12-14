import { compilerPlatformLayer } from "@ryot-io/plugin-build/vite/platform";
import { assert } from "@ryot-io/testing/assert";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Context, Effect, Layer, Queue, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { MiB } from "../protocol/limits";
import type { SidecarInboundFrame } from "../protocol/messages";
import { SandboxSidecarAdmission } from "./admission";
import { SandboxExecutionAuthority } from "./authority";
import type { SandboxSidecarClient } from "./client";
import { SANDBOX_LAUNCHER_PATH } from "./client";
import { compileTestScript } from "./compile.test-support";
import { SandboxCrashStore, sandboxProtectionKey } from "./crash-store";
import { SandboxExecutor } from "./executor";
import { ExecutionFiles } from "./file-access";
import { encodeJson } from "./host-call-args.test-support";
import { SandboxHostCallGate } from "./host-call-gate";
import { SandboxHostFunctions } from "./host-functions";
import {
	makeSandboxHostConfigLayer,
	slotPlan,
	unusedSandboxHostFunctions,
} from "./host.test-support";
import type { SandboxRunInput } from "./invocation";
import { SandboxSidecarQuarantine } from "./quarantine";
import { SandboxRecoveryStore } from "./recovery-store";
import {
	makeRunnerInput,
	nativePlatformLayer,
	recordingSidecarClient,
	type RunnerCompiled,
	type RunnerOptions,
} from "./runner-native.test-support";
import { SandboxStateStore } from "./state-store";
import { SandboxSidecarSupervisor } from "./supervisor";

type Event = Effect.Success<Connection["next"]>;
type Connection = Effect.Success<ReturnType<SandboxSidecarClient["Service"]["connect"]>>;
type NativeFrameEvidence = {
	readonly sidecar: string;
	readonly frame: Event | SidecarInboundFrame;
};
type NativeConnectionEvidence = {
	readonly sidecar: string;
	readonly generation: number;
	readonly connection: Connection;
};

// Every owner's user-trust process of one tier shares this label.
export const sandboxSidecarKind = (key: { readonly tier: string; readonly trust: string }) =>
	`${key.trust}/${key.tier}`;

export const killNativeConnection = Effect.fnUntraced(function* (connection: Connection) {
	if (process.platform === "linux") {
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
		const killer = yield* spawner.spawn(
			ChildProcess.make(SANDBOX_LAUNCHER_PATH, ["terminate", String(connection.pid)], {
				env: {},
				stdin: "ignore",
				stdout: "ignore",
				stderr: "ignore",
			}),
		);
		assert(
			Number(yield* killer.exitCode) === 0,
			"Canonical launcher rejected native test termination",
		);
	} else {
		process.kill(connection.pid, "SIGKILL");
	}
	return yield* connection.exit;
});

const hosts = Layer.succeed(SandboxHostFunctions, unusedSandboxHostFunctions());

const unused = () => Effect.die("Unexpected native recovery host dispatch");
const tightenedMemoryLimits = { heapBytes: 32 * MiB, externalBytes: 16 * MiB };

const files = Layer.succeed(ExecutionFiles, {
	open: () =>
		Effect.succeed({
			scratchWrite: unused,
			artifactReadRange: unused,
			harvest: () => Effect.succeed(null),
			filesystem: { scratch: false, artifact: false, namedArtifacts: [] },
		}),
});

export class NativeRecoveryEvidence extends Context.Service<
	NativeRecoveryEvidence,
	{
		readonly sent: NativeFrameEvidence[];
		readonly sentSignal: Queue.Queue<void>;
		readonly tightenedModules: Set<string>;
		readonly received: NativeFrameEvidence[];
		readonly connections: NativeConnectionEvidence[];
		readonly timeline: Array<{
			readonly sidecar: string;
			readonly direction: "sent" | "received";
			readonly frame: Event | SidecarInboundFrame;
		}>;
	}
>()("@ryot-io/sandbox/host/recovery-native.test-support/NativeRecoveryEvidence") {}

const recordingClient = recordingSidecarClient(
	Effect.map(NativeRecoveryEvidence, (evidence) => ({
		connected: (settings, connection) => {
			evidence.connections.push({
				connection,
				generation: connection.generation,
				sidecar: sandboxSidecarKind(settings),
			});
		},
		received: (frame, settings) =>
			Effect.sync(() => {
				const record = { frame, sidecar: sandboxSidecarKind(settings) };
				evidence.received.push(record);
				evidence.timeline.push({ ...record, direction: "received" });
			}),
		sent: (frame, settings) => {
			const record = { frame, sidecar: sandboxSidecarKind(settings) };
			evidence.sent.push(record);
			Queue.offerUnsafe(evidence.sentSignal, undefined);
			evidence.timeline.push({ ...record, direction: "sent" });
			return frame.type === "run" && evidence.tightenedModules.has(frame.module.sha256)
				? { ...frame, limits: { ...frame.limits, ...tightenedMemoryLimits } }
				: frame;
		},
	})),
);

export const nativeRecoveryLayer = Layer.mergeAll(
	hosts,
	files,
	recordingClient,
	SandboxHostCallGate.layer.pipe(Layer.provideMerge(SandboxSidecarAdmission.layer)),
	SandboxRecoveryStore.layer,
	SandboxSidecarQuarantine.layer,
	SandboxCrashStore.layer,
	Layer.succeed(SandboxExecutionAuthority, {
		resolve: (principal) => Effect.succeed(principal.pluginRevision === null ? "system" : "user"),
	}),
).pipe(
	Layer.provideMerge(compilerPlatformLayer),
	Layer.provideMerge(SandboxStateStore.memoryLayer),
	Layer.provideMerge(
		Layer.effect(
			NativeRecoveryEvidence,
			Effect.gen(function* () {
				return {
					sent: [],
					received: [],
					timeline: [],
					connections: [],
					tightenedModules: new Set<string>(),
					sentSignal: yield* Queue.unbounded<void>(),
				};
			}),
		),
	),
	Layer.provideMerge(makeSandboxHostConfigLayer({ plan: slotPlan(2048) })),
	Layer.provideMerge(nativePlatformLayer),
);

export const awaitSent = Effect.fnUntraced(function* (
	evidence: NativeRecoveryEvidence["Service"],
	predicate: () => boolean,
) {
	while (!predicate()) {
		yield* Queue.take(evidence.sentSignal);
	}
});

export const compileTightenedNative = Effect.fnUntraced(function* (source: string) {
	const compiled = yield* compileTestScript(source);
	(yield* NativeRecoveryEvidence).tightenedModules.add(sha256Hex(compiled.javascript));
	return compiled;
});

export const nativeInput = (
	compiled: RunnerCompiled,
	executionId: string,
	context: unknown = {},
	options: RunnerOptions = {},
) => makeRunnerInput(compiled, context, { ...options, executionId });

export const runSupervisedNative = Effect.fnUntraced(function* (
	supervisor: SandboxSidecarSupervisor["Service"],
	input: SandboxRunInput,
) {
	const service = yield* SandboxExecutor.make.pipe(
		Effect.provideService(SandboxSidecarSupervisor, supervisor),
	);
	return yield* service.run(input);
});

export const trackNativeKeys = Effect.gen(function* () {
	const quarantine = yield* SandboxSidecarQuarantine;
	const identities = new Set<string>();
	const executionIds = new Set<string>();
	const tracked = new Map<string, ReadonlyArray<string>>();
	return Effect.fnUntraced(function* (input: SandboxRunInput, trust: "user" | "system" = "user") {
		executionIds.add(input.executionId);
		const key = yield* encodeJson([trust, input.principal]);
		const existing = tracked.get(key);
		if (existing !== undefined) {
			return existing;
		}
		const protection = yield* quarantine.open(input.principal, trust);
		for (const identity of protection.identities) {
			identities.add(identity);
		}
		tracked.set(key, protection.identities);
		return protection.identities;
	});
});

const StoredProtection = Schema.fromJsonString(
	Schema.Struct({
		lease: Schema.Unknown,
		probation: Schema.Boolean,
		blockedUntilMs: Schema.Finite,
		strikes: Schema.Array(Schema.Unknown),
	}),
);

export const readProtection = Effect.fnUntraced(function* (identity: string) {
	const key = sandboxProtectionKey(identity);
	const stored = (yield* (yield* SandboxStateStore).read([key]).pipe(Effect.orDie)).get(key);
	return stored === undefined
		? null
		: yield* Schema.decodeEffect(StoredProtection)(stored).pipe(Effect.orDie);
});

export const expireQuarantine = Effect.fnUntraced(function* (identity: string) {
	const key = sandboxProtectionKey(identity);
	const protection = yield* readProtection(identity);
	if (protection === null) {
		return;
	}
	const value = stableStringify({ ...protection, blockedUntilMs: 0 });
	yield* (yield* SandboxStateStore)
		.update([key], () => ({ result: undefined, writes: new Map([[key, { value }]]) }))
		.pipe(Effect.orDie);
});
