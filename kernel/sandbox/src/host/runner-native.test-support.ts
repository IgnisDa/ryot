import { BunServices } from "@effect/platform-bun";
import { SandboxScriptId, UserId } from "@ryot-io/contract/schema/brands";
import { compilerPlatformLayer } from "@ryot-io/plugin-build/vite/platform";
import { assert } from "@ryot-io/testing/assert";
import { integrationTestLayer } from "@ryot-io/testing/integration-test";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { Effect, Layer, Result, Schema } from "effect";

import { SANDBOX_LIMITS } from "../protocol/limits";
import {
	SandboxInvocationResponseSchema,
	SandboxInvocationSchema,
	type SidecarHostCallFrame,
	type SidecarHostResultFrame,
	type SidecarInboundLogicalMessage,
	sidecarLane,
} from "../protocol/messages";
import { SandboxSidecarAdmission } from "./admission";
import { type HostResultProgress, SandboxSidecarClient } from "./client";
import type { compileTestScript } from "./compile.test-support";
import { makeUserPluginRevision } from "./executor.test-support";
import { encodeJson } from "./host-call-args.test-support";
import { SandboxHostCallGate } from "./host-call-gate";
import { makeSandboxHostConfigLayer } from "./host.test-support";
import type { BoundHostFunction, SandboxRunInput } from "./invocation";
import type { SandboxPinnedJournal } from "./pinned-journal";
import { emptyPinnedJournal } from "./pinned-journal.test-support";
import { makeUserPrincipal, makeUserSubject } from "./run-input.test-support";
import { selectSnapshotTier } from "./snapshot-tier";

export type RunnerCompiled = Effect.Success<ReturnType<typeof compileTestScript>>;
export type SidecarRecorder = {
	readonly retired?: (handle: string) => void;
	readonly connected?: (settings: SidecarSettings, connection: SidecarConnection) => void;
	readonly sent?: (
		frame: SidecarInboundLogicalMessage,
		settings: SidecarSettings,
	) => SidecarInboundLogicalMessage;
	readonly received?: (
		frame: Effect.Success<SidecarConnection["next"]>,
		settings: SidecarSettings,
	) => Effect.Effect<void>;
};

export type RunnerOptions = Partial<
	Pick<
		SandboxRunInput,
		"lane" | "checkpoint" | "executionId" | "inlineDurableHost" | "workflowExecutionId"
	>
> & {
	readonly replayJournal?: SandboxPinnedJournal;
	readonly filesystem?: { readonly artifact: boolean };
	readonly functions?: Readonly<Record<string, BoundHostFunction>>;
	readonly reply?: (
		frame: typeof SidecarHostCallFrame.Type,
	) => Effect.Effect<undefined | (typeof SidecarHostResultFrame.Type)["result"]>;
};
type SidecarSettings = Parameters<SandboxSidecarClient["Service"]["connect"]>[0];
type SidecarConnection = Effect.Success<ReturnType<SandboxSidecarClient["Service"]["connect"]>>;

const definitionEntryPoint = {
	workflow: "defineWorkflow",
	operation: "defineOperation",
	automation: "defineAutomation",
} as const;

export const defineNativeScript = (
	run: string,
	options: {
		readonly name?: string;
		readonly slug?: string;
		readonly input?: string;
		readonly output?: string;
		readonly imports?: string;
		readonly topLevel?: string;
		readonly kind?: keyof typeof definitionEntryPoint;
	} = {},
) => {
	const kind = options.kind ?? "operation";
	const schemas = `input: ${options.input ?? "Schema.Struct({})"}, output: ${options.output ?? "Schema.Unknown"},`;
	return `
${kind === "workflow" ? 'import { Effect } from "@ryot-io/plugin-backend-sdk/workflow";\nimport { Schema } from "@ryot-io/plugin-kit/effect";' : 'import { Effect, Schema } from "@ryot-io/plugin-kit/effect";'}
${kind === "operation" ? 'import type { ExecutionMetadata, ScriptHost } from "@ryot-io/plugin-backend-sdk/core";\nimport { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";' : ""}
${kind === "workflow" ? 'import { defineWorkflow } from "@ryot-io/plugin-backend-sdk/workflow";' : ""}
${kind === "automation" ? 'import { defineAutomation } from "@ryot-io/plugin-backend-sdk/automation";' : ""}
${options.imports ?? ""}
${options.topLevel ?? ""}
${kind === "operation" ? `const nativeSchemas = { ${schemas} };\nconst nativeRun: (input: typeof nativeSchemas.input.Type, host: ScriptHost, execution: ExecutionMetadata) => Effect.Effect<typeof nativeSchemas.output.Type, unknown> = ${run};` : ""}
export default ${definitionEntryPoint[kind]}({
  name: "${options.name ?? "Native runner"}", slug: "${options.slug ?? "native-runner"}",
  ${kind === "automation" ? 'trigger: { targets: [{ owner: { kind: "self" }, operation: "emit", resource: "signal", signalSchemaSlug: "changed" }], inputProjection: { signal: { properties: ["message"] } } },' : schemas}
  run: ${kind === "operation" ? "(input, host, execution) => Effect.map(nativeRun(input, host, execution), (output) => ({ output }))" : run},
});
`;
};

export const nativePlatformLayer = Layer.mergeAll(BunServices.layer, compilerPlatformLayer);

const liveSidecarClient = Layer.mergeAll(integrationTestLayer, SandboxSidecarClient.layer);

export const recordingSidecarClient = <R>(makeRecorder: Effect.Effect<SidecarRecorder, never, R>) =>
	Layer.effect(
		SandboxSidecarClient,
		Effect.gen(function* () {
			const real = yield* SandboxSidecarClient;
			const recorder = yield* makeRecorder;
			return {
				connect: Effect.fnUntraced(function* (settings: SidecarSettings) {
					const connection = yield* real.connect(settings);
					recorder.connected?.(settings, connection);
					return {
						...connection,
						next: connection.next.pipe(
							Effect.tap((frame) => recorder.received?.(frame, settings) ?? Effect.void),
						),
						retire: (handle: string) =>
							connection
								.retire(handle)
								.pipe(Effect.tap(() => Effect.sync(() => recorder.retired?.(handle)))),
						send: (frame: SidecarInboundLogicalMessage, progress?: HostResultProgress) =>
							connection.send(recorder.sent?.(frame, settings) ?? frame, progress),
					};
				}),
			};
		}),
	).pipe(Layer.provide(liveSidecarClient));

export const runnerNativeLayer = Layer.mergeAll(
	liveSidecarClient,
	SandboxHostCallGate.layer.pipe(Layer.provideMerge(SandboxSidecarAdmission.layer)),
).pipe(Layer.provideMerge(makeSandboxHostConfigLayer()), Layer.provideMerge(nativePlatformLayer));

export const makeRunnerInput = (
	compiled: RunnerCompiled,
	context: unknown,
	options: RunnerOptions = {},
): SandboxRunInput => {
	const userId = UserId.make("native-runner-owner");
	const contentHash = sha256Hex(compiled.javascript);
	return {
		context,
		compiledFormat: compiled.format,
		compiledCode: compiled.javascript,
		lane: options.lane ?? "interactive",
		...(options.checkpoint === undefined ? {} : { checkpoint: options.checkpoint }),
		startedAt: "2026-08-06T00:00:00.000Z",
		executionId: options.executionId ?? "native-runner-execution",
		principal: makeUserPrincipal({
			contentHash,
			metadata: compiled.manifest,
			subject: makeUserSubject(userId),
			scriptId: SandboxScriptId.make("native-runner-script"),
			pluginRevision: makeUserPluginRevision({
				ownerId: userId,
				compiledHashes: { [compiled.manifest.slug]: contentHash },
			}),
		}),
		...(options.workflowExecutionId === undefined
			? {}
			: { workflowExecutionId: options.workflowExecutionId }),
		...(options.workflowExecutionId === undefined && options.replayJournal === undefined
			? {}
			: { replayJournal: options.replayJournal ?? emptyPinnedJournal }),
		...(options.inlineDurableHost === undefined
			? {}
			: { inlineDurableHost: options.inlineDurableHost }),
	};
};

export const runNativeOutcome = Effect.fnUntraced(function* (
	compiled: RunnerCompiled,
	context: unknown,
	options: RunnerOptions = {},
) {
	return yield* Effect.scoped(
		Effect.gen(function* () {
			const client = yield* SandboxSidecarClient;
			const gate = yield* SandboxHostCallGate;
			const selected = selectSnapshotTier(compiled.manifest.runtimeImports);
			assert(Result.isSuccess(selected));
			const tier = selected.success;
			const generation = 1;
			const handle = sha256Hex(`${compiled.javascript}:${options.executionId ?? "runner"}`);
			const input = makeRunnerInput(compiled, context, options);
			const connection = yield* client.connect({
				tier,
				generation,
				threads: 1,
				maxActive: 1,
				trust: "user",
				maxRss: 450 * 1024 * 1024,
				memoryBudget: 388 * 1024 * 1024,
			});
			const ready = yield* connection.next;
			assert(ready.type === "ready");
			const filesystem = {
				scratch: false,
				namedArtifacts: [],
				artifact: options.filesystem?.artifact ?? false,
			};
			const registration = yield* gate.register({
				input,
				handle,
				generation,
				instance: `user/${tier}`,
				parentSpan: yield* Effect.currentSpan,
				apiFunctions: options.functions ?? {},
				files: {
					filesystem,
					harvest: () => Effect.succeed(null),
					scratchWrite: () => Effect.die("Unexpected runner scratch write"),
					artifactReadRange: () => Effect.die("Unexpected runner artifact read"),
				},
			});
			yield* connection.register(handle, sidecarLane(input.lane));
			yield* Effect.addFinalizer(() => connection.close.pipe(Effect.orDie));
			const invocation = yield* Schema.decodeUnknownEffect(SandboxInvocationSchema)({
				context,
				filesystem,
				mode: "definition",
				startedAt: input.startedAt,
				executionId: input.executionId,
				compiledFormat: compiled.format,
				metadata: input.principal.metadata,
				scriptId: input.principal.scriptId,
				apiFunctions: [...Object.keys(options.functions ?? {}), "replayJournal"],
				...(input.checkpoint === undefined ? {} : { checkpoint: input.checkpoint }),
				...(input.workflowExecutionId === undefined
					? {}
					: { workflowExecutionId: input.workflowExecutionId }),
				...(registration.journal === undefined ? {} : { journal: registration.journal }),
				inlineDurableCapabilities: input.inlineDurableHost?.capabilities ?? [],
			});
			const jsonInput = yield* Schema.decodeUnknownEffect(Schema.Json)(invocation);
			yield* connection.send({
				tier,
				handle,
				seq: 0,
				generation,
				type: "run",
				input: jsonInput,
				lane: sidecarLane(input.lane),
				module: { source: compiled.javascript, sha256: input.principal.contentHash },
				limits: { ...SANDBOX_LIMITS.isolate, deadlineMs: SANDBOX_LIMITS.execution.timeoutMs },
			});
			const controls: string[] = [];
			for (;;) {
				const event = yield* connection.next;
				if (event.type === "hostCall") {
					controls.push(event.name);
					const result = options.reply === undefined ? undefined : yield* options.reply(event);
					yield* connection.send(
						result === undefined
							? yield* registration.dispatch(event)
							: {
									result,
									seq: event.seq,
									type: "hostResult",
									handle: event.handle,
									generation: event.generation,
								},
					);
					continue;
				}
				assert(event.type === "done", yield* encodeJson(event));
				return {
					controls,
					outcome: event.outcome,
					inline: yield* registration.inlineEntries,
					pendingInline: yield* registration.pendingEntries,
				};
			}
		}).pipe(Effect.withSpan("sandbox.native-runner-test")),
	);
});

export const runNative = Effect.fnUntraced(function* (
	compiled: RunnerCompiled,
	context: unknown,
	options: RunnerOptions = {},
) {
	const { outcome, ...run } = yield* runNativeOutcome(compiled, context, options);
	assert(outcome.status === "completed", yield* encodeJson(outcome));
	const response = yield* Schema.decodeUnknownEffect(SandboxInvocationResponseSchema)(
		outcome.value,
	);
	return { ...run, response };
});
