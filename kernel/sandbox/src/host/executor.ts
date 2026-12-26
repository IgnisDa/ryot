import { SandboxRunError, TimeoutError, unknownToMessage } from "@ryot-io/contract/errors";
import { isSandboxHostCapability } from "@ryot-io/contract/modules/scripts/wire";
import { SANDBOX_COMPILED_FORMAT } from "@ryot-io/plugin-build/backend/protocol";
import { utf8ByteLength } from "@ryot-io/ts-utils/bytes";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { jsonByteLength, stableStringify } from "@ryot-io/ts-utils/json";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
import { Cause, Clock, Context, Effect, Layer, Option, Schema } from "effect";

import {
	SANDBOX_LIMITS,
	SANDBOX_LOG_TRUNCATION_MARKER,
	sandboxContextError,
} from "../protocol/limits";
import {
	type SandboxInvocationResponse,
	SandboxInvocationResponseSchema,
	SandboxInvocationSchema,
	type SidecarDoneFrame,
} from "../protocol/messages";
import { bindObservabilityHostFunctions } from "./bridge-adapter";
import { ExecutionFiles } from "./file-access";
import { isSandboxFilesystemGrantCapability } from "./filesystem-grants";
import { SandboxHostCallGate } from "./host-call-gate";
import { sandboxDurableHostDispatchStrategy } from "./host-execution-policy";
import { SandboxHostFunctions } from "./host-functions";
import {
	type BoundHostFunction,
	sandboxPlatformFailureKind,
	type SandboxRunInput,
} from "./invocation";
import { encodedJsonBytes } from "./json-bytes";
import { recordSandboxExecution, type SandboxExecutionOutcome, sandboxMetricKind } from "./metrics";
import {
	makeObservabilitySandboxApiFunctions,
	makeSandboxObservabilityCollector,
	mergeSandboxExecutionLogs,
} from "./observability";
import {
	SandboxSidecarSupervisor,
	SidecarGenerationError,
	SidecarRecoverySuspended,
} from "./supervisor";

type FinishedInvocation = {
	readonly response: SandboxInvocationResponse;
	readonly harvest: null | { readonly chunkHandles: ReadonlyArray<string> };
};

const decodeResponse = Schema.decodeUnknownEffect(SandboxInvocationResponseSchema, {
	onExcessProperty: "error",
});

// A run keeps its lease while its host calls settle, so live executions bind only capabilities that
// start no run; service capabilities are dispatched by the workflow body instead.
const resourceFreeStrategies = new Set<ReturnType<typeof sandboxDurableHostDispatchStrategy>>([
	"activity",
	"diagnostic",
]);

export const selectSandboxHostFunctions = (
	boundApiFunctions: Readonly<Record<string, BoundHostFunction>>,
	input: Pick<SandboxRunInput, "principal" | "workflowExecutionId">,
) => {
	const selected: Record<string, BoundHostFunction> = {};
	const workflow =
		input.workflowExecutionId !== undefined || input.principal.metadata.kind === "workflow";
	for (const name of input.principal.metadata.capabilities ?? []) {
		if (
			!isSandboxHostCapability(name) ||
			isSandboxFilesystemGrantCapability(name) ||
			(workflow && name !== "log" && name !== "span") ||
			!resourceFreeStrategies.has(sandboxDurableHostDispatchStrategy(name))
		) {
			continue;
		}
		const fn = boundApiFunctions[name];
		if (fn !== undefined) {
			selected[name] = fn;
		}
	}
	return selected;
};

export class SandboxExecutor extends Context.Service<SandboxExecutor>()(
	"@ryot-io/sandbox/host/executor/SandboxExecutor",
	{
		make: Effect.gen(function* () {
			const supervisor = yield* SandboxSidecarSupervisor;
			const gate = yield* SandboxHostCallGate;
			const files = yield* ExecutionFiles;
			const hostFunctions = yield* SandboxHostFunctions;
			const run = Effect.fn("SandboxExecutor.run")(function* (input: SandboxRunInput) {
				const executionStartedAt = yield* Clock.currentTimeMillis;
				const kind = sandboxMetricKind(input.principal);
				const declaration = input.mode === "declaration";
				let terminal:
					| undefined
					| {
							readonly durationMs: number;
							readonly responseBytes: number;
							readonly outcome: SandboxExecutionOutcome;
					  };
				return yield* Effect.scoped(
					Effect.gen(function* () {
						if (declaration !== (input.principal.subject.type === "plugin-build")) {
							return yield* new SandboxRunError({
								kind: "invalid-input",
								message: "Sandbox declarations run only for a plugin build",
							});
						}
						const lease = input.lease ?? (yield* supervisor.reserve(input.principal, input.lane));
						const context = input.context ?? {};
						const contextError = sandboxContextError(context, input.contextBytes);
						if (contextError !== null) {
							return yield* new SandboxRunError({ kind: "invalid-input", message: contextError });
						}
						if (
							input.compiledFormat !== SANDBOX_COMPILED_FORMAT ||
							utf8ByteLength(input.compiledCode) > SANDBOX_LIMITS.compiler.javascriptBytes ||
							sha256Hex(input.compiledCode) !== input.principal.contentHash
						) {
							return yield* new SandboxRunError({
								kind: "missing-artifact",
								message: "Sandbox compiled module does not match its pinned artifact",
							});
						}
						const parentSpan = yield* Effect.currentSpan;
						const collector = makeSandboxObservabilityCollector();
						const selected = declaration
							? {}
							: selectSandboxHostFunctions(
									{
										...(yield* hostFunctions.bind(input)),
										...bindObservabilityHostFunctions(
											makeObservabilitySandboxApiFunctions(collector),
											input,
										),
									},
									input,
								);
						const result = yield* supervisor.run<FinishedInvocation>({
							lease,
							lane: input.lane,
							principal: input.principal,
							executionId: input.executionId,
							pinHash: sha256Hex(
								stableStringify({
									context,
									principal: input.principal,
									startedAt: input.startedAt,
									journal: input.replayJournal?.entries,
									workflowExecutionId: input.workflowExecutionId,
								}),
							),
							prepare: (identity) =>
								Effect.gen(function* () {
									const access = yield* files.open(input);
									const registration = yield* gate
										.register({
											...identity,
											input,
											parentSpan,
											files: access,
											apiFunctions: selected,
										})
										.pipe(
											Effect.mapError(
												() =>
													new SandboxRunError({
														kind: "invalid-input",
														message: "Sandbox host registration is invalid",
													}),
											),
										);
									const invocation = yield* Schema.decodeUnknownEffect(SandboxInvocationSchema, {
										onExcessProperty: "error",
									})(
										declaration
											? {
													mode: "declaration",
													executionId: input.executionId,
													compiledFormat: SANDBOX_COMPILED_FORMAT,
												}
											: {
													context,
													...(input.checkpoint === undefined
														? {}
														: { checkpoint: input.checkpoint }),
													mode: "definition",
													startedAt: input.startedAt,
													executionId: input.executionId,
													metadata: input.principal.metadata,
													scriptId: input.principal.scriptId,
													apiFunctions: Object.keys(selected),
													compiledFormat: SANDBOX_COMPILED_FORMAT,
													...(registration.journal === undefined
														? {}
														: { journal: registration.journal }),
													...(input.workflowExecutionId === undefined
														? {}
														: { workflowExecutionId: input.workflowExecutionId }),
													...(input.inlineDurableHost === undefined
														? {}
														: { inlineDurableCapabilities: input.inlineDurableHost.capabilities }),
													filesystem: access.filesystem,
												},
									).pipe(
										Effect.mapError(
											() =>
												new SandboxRunError({
													kind: "invalid-input",
													message: "Sandbox invocation is invalid",
												}),
										),
									);
									const json = yield* Schema.decodeUnknownEffect(Schema.Json)(invocation).pipe(
										Effect.mapError(
											() =>
												new SandboxRunError({
													kind: "invalid-input",
													message: "Sandbox invocation is not JSON",
												}),
										),
									);
									if (
										encodedJsonBytes(json, SANDBOX_LIMITS.execution.requestBytes) >
										SANDBOX_LIMITS.execution.requestBytes
									) {
										return yield* new SandboxRunError({
											kind: "invalid-input",
											message: "Sandbox invocation exceeds its byte limit",
										});
									}
									return {
										input: json,
										gate: registration,
										module: { source: input.compiledCode, sha256: input.principal.contentHash },
										finish: Effect.fnUntraced(function* (done: typeof SidecarDoneFrame.Type) {
											const outcome = done.outcome;
											if (
												outcome.status === "cancelled" ||
												(outcome.status === "limit" &&
													(outcome.limit === "cpu" || outcome.limit === "deadline"))
											) {
												return yield* new TimeoutError({
													message: "Sandbox execution exceeded its time budget",
												});
											}
											if (outcome.status !== "completed") {
												return yield* new SandboxRunError({
													kind: "script-failure",
													message: outcome.message,
												});
											}
											const response = yield* decodeResponse(outcome.value).pipe(
												Effect.mapError(
													() =>
														new SandboxRunError({
															kind: "infrastructure",
															message: "Sandbox sidecar returned an invalid invocation response",
														}),
												),
											);
											if (!response.success) {
												return { response, harvest: null };
											}
											const completed =
												isObjectRecord(response.value) && response.value["state"] === "completed"
													? response.value["output"]
													: response.value;
											const output =
												input.harvestRoot !== undefined && isObjectRecord(completed)
													? completed[input.harvestRoot]
													: completed;
											return { response, harvest: yield* access.harvest(output) };
										}),
									};
								}),
						});
						const { harvest, response } = result.finished;
						const totalMs = Math.max(1, (yield* Clock.currentTimeMillis) - executionStartedAt);
						terminal = {
							durationMs: totalMs,
							responseBytes: jsonByteLength(response) ?? 0,
							outcome: response.success ? "success" : "failure",
						};
						const consoleLogs = [
							...response.logs,
							...result.done.console.entries.map((entry) => entry.message),
						];
						if (result.done.console.truncated) {
							consoleLogs.push(SANDBOX_LOG_TRUNCATION_MARKER);
						}
						return {
							harvest,
							inline: result.inline,
							recovery: result.recovery,
							success: response.success,
							executionId: input.executionId,
							pendingInline: result.pendingInline,
							value: response.success ? response.value : null,
							error: response.success ? null : response.error,
							logs: mergeSandboxExecutionLogs(consoleLogs, collector),
							timing: { totalMs, executionMs: response.timing.executionMs },
						};
					}),
				).pipe(
					Effect.mapError((error) =>
						error instanceof TimeoutError ||
						error instanceof SandboxRunError ||
						error instanceof SidecarGenerationError ||
						error instanceof SidecarRecoverySuspended
							? error
							: new SandboxRunError({
									message: unknownToMessage(error),
									kind: sandboxPlatformFailureKind(error),
								}),
					),
					Effect.onExit((exit) =>
						Effect.gen(function* () {
							const error =
								exit._tag === "Failure" ? Cause.findErrorOption(exit.cause) : Option.none();
							yield* recordSandboxExecution({
								kind,
								...(terminal ?? {
									responseBytes: 0,
									durationMs: Math.max(1, (yield* Clock.currentTimeMillis) - executionStartedAt),
									outcome:
										Option.isSome(error) && error.value instanceof TimeoutError
											? "timeout"
											: "failure",
								}),
							});
							return undefined;
						}),
					),
				);
			}, Effect.withSpan("sandbox.execution"));
			return { run, reserve: supervisor.reserve, completeRecovery: supervisor.completeRecovery };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provideMerge(SandboxHostCallGate.layer),
		Layer.provide(ExecutionFiles.layer),
		Layer.provideMerge(SandboxSidecarSupervisor.layer),
	);
}
