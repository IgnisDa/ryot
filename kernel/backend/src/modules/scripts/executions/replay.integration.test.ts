import { expect } from "bun:test";

import { SandboxScriptId } from "@ryot-io/contract/schema/brands";
import { SandboxExecutor } from "@ryot-io/sandbox/host/executor";
import { stubRuntimeSandboxExecutor } from "@ryot-io/sandbox/host/executor.test-support";
import { makeSandboxShortWait } from "@ryot-io/sandbox/host/short-wait";
import { SidecarRecoverySuspended } from "@ryot-io/sandbox/host/supervisor";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { layer } from "@voila.dev/effect-bun-test";
import { Cause, Context, Effect, Exit, Layer, Option, Ref } from "effect";
import { WorkflowEngine, WorkflowInstance } from "effect/workflow/WorkflowEngine";

import { makeWorkflowEngine, testExecutionId } from "#testing/effect";

import { SandboxDurableHostDispatcher } from "../host/durable-dispatcher";
import {
	compiledArtifactsLayer,
	scriptRepositoryLayer,
	unusedKernelWorkflowReferencesLayer,
} from "./fixtures.test-support";
import { executeSandboxReplay, recordedSandboxReplay, SandboxRecoverySuspended } from "./replay";
import { ScriptExecutionWorkflow } from "./workflow";

const queuedReplay = {
	journal: [],
	workflowExecutionId: "workflow-id",
	startedAt: "2026-01-01T00:00:00.000Z",
};

const dispatcherLayer = Layer.succeed(SandboxDurableHostDispatcher, {
	dispatch: () => Effect.die("durable dispatch is not expected"),
	settleInline: () => Effect.die("inline dispatch is not expected"),
});

type RuntimeRunInput = Parameters<SandboxExecutor["Service"]["run"]>[0];
type RuntimeRunResult = Effect.Success<ReturnType<SandboxExecutor["Service"]["run"]>>;
const recoveryPinHash = sha256Hex("durable-queue-test-recovery-pin");
const recoveryIdentity = (executionId: string) => ({
	executionId,
	instance: "system/core",
	pinHash: recoveryPinHash,
});

class RecordedRuns extends Context.Service<
	RecordedRuns,
	{
		readonly reserved: Effect.Effect<ReadonlyArray<string>>;
		readonly recovered: Effect.Effect<ReadonlyArray<string>>;
		readonly runs: Effect.Effect<ReadonlyArray<RuntimeRunInput>>;
	}
>()("@ryot-io/kernel-backend/modules/scripts/executions/replay.integration.test/RecordedRuns") {}

const runtimeSandboxLayer = (
	respond: (input: RuntimeRunInput) => Effect.Effect<Omit<RuntimeRunResult, "recovery">>,
) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const runs = yield* Ref.make<ReadonlyArray<RuntimeRunInput>>([]);
			const reserved = yield* Ref.make<ReadonlyArray<string>>([]);
			const recovered = yield* Ref.make<ReadonlyArray<string>>([]);
			const stub = stubRuntimeSandboxExecutor((input) =>
				Ref.update(runs, (all) => [...all, input]).pipe(
					Effect.andThen(respond(input)),
					Effect.map((result) => ({ ...result, recovery: recoveryIdentity(input.executionId) })),
				),
			);
			const runtime = {
				...stub,
				completeRecovery: (identity: { readonly executionId: string }) =>
					Ref.update(recovered, (all) => [...all, identity.executionId]),
				reserve: (principal: RuntimeRunInput["principal"], lane: RuntimeRunInput["lane"]) =>
					Ref.update(reserved, (all) => [...all, lane]).pipe(
						Effect.andThen(stub.reserve(principal, lane)),
					),
			};
			return Layer.merge(
				Layer.succeed(SandboxExecutor, runtime),
				Layer.succeed(RecordedRuns, {
					runs: Ref.get(runs),
					reserved: Ref.get(reserved),
					recovered: Ref.get(recovered),
				}),
			);
		}),
	);

type InlineSettlement = { lane: string; context: unknown; startedAt: string; executionId: string };

class RecordedSettlements extends Context.Service<
	RecordedSettlements,
	{ readonly settlements: Effect.Effect<ReadonlyArray<InlineSettlement>> }
>()(
	"@ryot-io/kernel-backend/modules/scripts/executions/replay.integration.test/RecordedSettlements",
) {}

const settlingDispatcherLayer = Layer.unwrap(
	Effect.gen(function* () {
		const settlements = yield* Ref.make<ReadonlyArray<InlineSettlement>>([]);
		return Layer.merge(
			Layer.succeed(SandboxDurableHostDispatcher, {
				dispatch: () => Effect.die("durable dispatch is not expected"),
				settleInline: (requests, context, _principal, lane, executionId, startedAt) =>
					Effect.gen(function* () {
						yield* Ref.update(settlements, (all) => [
							...all,
							{ lane, context, startedAt, executionId },
						]);
						return requests.map(() => ({ value: "cached", state: "success" as const }));
					}),
			}),
			Layer.succeed(RecordedSettlements, { settlements: Ref.get(settlements) }),
		);
	}),
);

const inlineScriptId = SandboxScriptId.make("inline-script-id");
const inlineCode = "code";
const inlineContentHash = sha256Hex(inlineCode);
const inlineRepositoryLayer = scriptRepositoryLayer(() => ({
	providerId: null,
	compiledFormat: 1,
	id: inlineScriptId,
	compiledCode: inlineCode,
	contentHash: inlineContentHash,
	metadata: { runtimeImports: [] },
}));
const inlineArtifactsLayer = compiledArtifactsLayer(inlineRepositoryLayer);
const inlinePrincipal = (capabilities: ReadonlyArray<string>) => ({
	providerId: null,
	pluginRevision: null,
	scriptSlug: "inline",
	scriptId: inlineScriptId,
	contentHash: inlineContentHash,
	subject: { type: "system" as const },
	metadata: { runtimeImports: [], capabilities: [...capabilities] },
});
const inlineWorkflowId = testExecutionId("workflow-id");
const inlineRequest = {
	index: 3,
	kind: "host" as const,
	name: "getCachedValue",
	args: { args: ["key"], capability: "getCachedValue" as const },
};

layer(
	Layer.mergeAll(
		settlingDispatcherLayer,
		unusedKernelWorkflowReferencesLayer,
		inlineArtifactsLayer,
		runtimeSandboxLayer((input) =>
			Effect.gen(function* () {
				const inline = input.inlineDurableHost;
				const results = inline?.capabilities.includes("getCachedValue")
					? yield* inline.settle([inlineRequest], makeSandboxShortWait(), () => Effect.void)
					: null;
				return {
					logs: [],
					error: null,
					success: true,
					harvest: null,
					pendingInline: [],
					value: results?.length ?? 0,
					executionId: input.executionId,
					timing: { totalMs: 1, executionMs: 1 },
					inline: results
						? [{ request: inlineRequest, value: { value: "cached", state: "success" as const } }]
						: [],
				};
			}),
		),
	),
)((test) => {
	test.effect(
		"offers inline settlement only for declared activity capabilities",
		() => {
			return Effect.gen(function* () {
				const before = (yield* (yield* RecordedRuns).runs).length;
				const reservedBefore = (yield* (yield* RecordedRuns).reserved).length;
				yield* executeSandboxReplay({
					lane: "background",
					context: { item: 1 },
					workflowExecutionId: inlineWorkflowId,
					startedAt: "2026-01-01T00:00:00.000Z",
					executionId: `${inlineWorkflowId}-replay-2`,
					principal: inlinePrincipal(["invokeCapability", "getCachedValue", "log"]),
					journal: [0, 1, 2].map((index) => ({
						value: null,
						request: { ...inlineRequest, index },
					})),
				});
				yield* executeSandboxReplay({
					context: {},
					journal: [],
					lane: "interactive",
					workflowExecutionId: "other-id",
					executionId: "other-id-replay-0",
					startedAt: "2026-01-01T00:00:00.000Z",
					principal: inlinePrincipal(["invokeCapability"]),
				});
				const runs = (yield* (yield* RecordedRuns).runs).slice(before);
				const offered = runs.map(({ inlineDurableHost: inline }) =>
					inline ? inline.capabilities : null,
				);

				expect(offered).toEqual([["getCachedValue"], []]);
				expect(runs.map((run) => run.replayJournal?.entries.length)).toEqual([3, 0]);
				expect(runs.map((run) => run.lane)).toEqual(["background", "interactive"]);
				expect((yield* (yield* RecordedRuns).reserved).slice(reservedBefore)).toEqual([
					"background",
					"interactive",
				]);
				expect(yield* (yield* RecordedSettlements).settlements).toEqual([
					{
						lane: "background",
						context: { item: 1 },
						executionId: inlineWorkflowId,
						startedAt: "2026-01-01T00:00:00.000Z",
					},
				]);
			});
		},
		testTimeout,
	);
});

const recordingEngine = Effect.sync(() => {
	const steps = new Map<string, Exit.Exit<unknown, unknown>>();
	const engine = makeWorkflowEngine({
		deferredResult: (deferred) =>
			Effect.sync(() => Option.fromUndefinedOr(steps.get(deferred.name))),
		deferredDone: (_deferred, completion) =>
			Effect.sync(() => {
				steps.set(completion.deferredName, completion.exit);
			}),
	});
	return {
		steps,
		run: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
			effect.pipe(
				Effect.provideService(WorkflowEngine, engine),
				Effect.provideService(
					WorkflowInstance,
					WorkflowInstance.initial(ScriptExecutionWorkflow, "recorded-workflow"),
				),
			),
	};
});

const recordedInput = {
	lane: "background" as const,
	...queuedReplay,
	context: {},
	principal: inlinePrincipal([]),
	workflowExecutionId: "recorded-workflow",
	executionId: "recorded-workflow-replay-0",
};

layer(
	Layer.mergeAll(
		dispatcherLayer,
		unusedKernelWorkflowReferencesLayer,
		inlineArtifactsLayer,
		runtimeSandboxLayer((input) =>
			Effect.succeed({
				logs: [],
				inline: [],
				error: null,
				success: true,
				harvest: null,
				pendingInline: [],
				value: "recorded",
				executionId: input.executionId,
				timing: { totalMs: 1, executionMs: 1 },
			}),
		),
	),
)((test) => {
	test.effect(
		"records a replay's outcome and reads it instead of running the script again",
		() =>
			Effect.gen(function* () {
				const engine = yield* recordingEngine;
				const first = yield* engine.run(recordedSandboxReplay(recordedInput));
				const second = yield* engine.run(recordedSandboxReplay(recordedInput));
				const recorded = yield* RecordedRuns;

				expect(second).toEqual(first);
				expect(first.value).toBe("recorded");
				expect([...engine.steps.keys()]).toEqual(["sandbox-replay/recorded-workflow-replay-0"]);
				expect((yield* recorded.runs).map(({ executionId }) => executionId)).toEqual([
					"recorded-workflow-replay-0",
				]);
				expect(yield* recorded.recovered).toEqual([
					"recorded-workflow-replay-0",
					"recorded-workflow-replay-0",
				]);
			}),
		testTimeout,
	);

	test.effect(
		"records a typed replay failure but runs the replay again after a defect",
		() =>
			Effect.gen(function* () {
				const engine = yield* recordingEngine;
				let runs = 0;
				const failing = (failure: Effect.Effect<never, SidecarRecoverySuspended>) =>
					stubRuntimeSandboxExecutor(() => Effect.suspend(() => ((runs += 1), failure)));
				const suspended = failing(
					Effect.fail(new SidecarRecoverySuspended({ instance: "instance-1" })),
				);
				for (let attempt = 0; attempt < 2; attempt += 1) {
					assertExitFails(
						yield* engine.run(
							recordedSandboxReplay(recordedInput).pipe(
								Effect.provideService(SandboxExecutor, suspended),
								Effect.exit,
							),
						),
						new SandboxRecoverySuspended({ instance: "instance-1" }),
					);
				}
				expect(runs).toBe(1);

				const crashed = failing(Effect.die("sandbox crashed"));
				const crashedInput = { ...recordedInput, executionId: "recorded-workflow-replay-1" };
				for (let attempt = 0; attempt < 2; attempt += 1) {
					const exit = yield* engine.run(
						recordedSandboxReplay(crashedInput).pipe(
							Effect.provideService(SandboxExecutor, crashed),
							Effect.exit,
						),
					);
					assert(Exit.isFailure(exit) && Cause.hasDies(exit.cause));
				}
				expect(runs).toBe(3);
				expect([...engine.steps.keys()]).toEqual(["sandbox-replay/recorded-workflow-replay-0"]);
			}),
		testTimeout,
	);
});
