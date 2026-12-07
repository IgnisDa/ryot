import { expect } from "bun:test";

import { SandboxProviderId, SandboxScriptId } from "@ryot-app/contract/schema/brands";
import { emptySandboxExecutionMetadata } from "@ryot-app/contract/testing";
import { SandboxExecutor } from "@ryot-app/sandbox/host/executor";
import { stubRuntimeSandboxExecutor } from "@ryot-app/sandbox/host/executor.test-support";
import { readPinnedJournal } from "@ryot-app/sandbox/host/pinned-journal.test-support";
import { makeSandboxShortWait } from "@ryot-app/sandbox/host/short-wait";
import { SidecarRecoverySuspended } from "@ryot-app/sandbox/host/supervisor";
import { assert } from "@ryot-app/testing/assert";
import { assertExitFails } from "@ryot-app/testing/effect-assertions";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { utf8ByteLength } from "@ryot-app/ts-utils/bytes";
import { sha256Hex } from "@ryot-app/ts-utils/crypto";
import { layer } from "@voila.dev/effect-bun-test";
import { Cause, Context, Effect, Exit, Layer, Option, Ref, Schema } from "effect";
import { WorkflowEngine, WorkflowInstance } from "effect/workflow/WorkflowEngine";

import { makeWorkflowEngine, testExecutionId } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { SandboxDurableHostDispatcher } from "../host/durable-dispatcher";
import { SandboxPluginScriptResolver } from "../registry/plugin-script-resolver";
import { SandboxWorkflowReferenceRepository } from "../registry/workflow-references";
import {
	compiledArtifactsLayer,
	hotSwapScript,
	scriptRepositoryLayer,
	unusedKernelWorkflowReferencesLayer,
} from "./fixtures.test-support";
import { executeSandboxReplay, recordedSandboxReplay, SandboxRecoverySuspended } from "./replay";
import { SandboxWorkflowPinning, ScriptExecutionWorkflow } from "./workflow";

const queuedReplay = {
	journal: [],
	workflowExecutionId: "workflow-id",
	startedAt: "2026-01-01T00:00:00.000Z",
};
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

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
>()("@ryot-app/kernel-backend/modules/scripts/executions/replay.integration.test/RecordedRuns") {}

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
	"@ryot-app/kernel-backend/modules/scripts/executions/replay.integration.test/RecordedSettlements",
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

const historicalScriptId = SandboxScriptId.make("historical-script-id");
const activeScriptId = SandboxScriptId.make("active-script-id");
const historicalContent = `
case "$EXECUTION_ID" in
  *-replay-0) printf 'pending:pinned-v1' ;;
  *) printf 'completed:pinned-v1' ;;
esac
`;
const replacementContent = "printf 'completed:active-v2'";
const hotSwapMetadata = {
	...emptySandboxExecutionMetadata,
	name: "Workflow",
	slug: "workflow",
	kind: "workflow" as const,
};
const historical = hotSwapScript(historicalScriptId, historicalContent, hotSwapMetadata);
const replacement = hotSwapScript(activeScriptId, replacementContent, hotSwapMetadata);
const hotSwapRepositoryLayer = scriptRepositoryLayer(
	(scriptId) => (scriptId === historicalScriptId ? historical : replacement),
	{ isPluginScript: () => Effect.succeed(true) },
);
const hotSwapArtifactsLayer = compiledArtifactsLayer(hotSwapRepositoryLayer);

class ActiveScript extends Context.Service<
	ActiveScript,
	{ readonly activate: (id: typeof historicalScriptId) => Effect.Effect<void> }
>()("@ryot-app/kernel-backend/modules/scripts/executions/replay.integration.test/ActiveScript") {}

const hotSwapResolverLayer = Layer.unwrap(
	Effect.gen(function* () {
		const active = yield* Ref.make(historicalScriptId);
		return Layer.merge(
			Layer.mock(SandboxPluginScriptResolver)({
				findActiveScriptById: () =>
					Ref.get(active).pipe(
						Effect.map((id) => (id === historicalScriptId ? historical : replacement)),
					),
			}),
			Layer.succeed(ActiveScript, { activate: (id) => Ref.set(active, id) }),
		);
	}),
);

layer(
	SandboxWorkflowPinning.layer.pipe(
		Layer.provideMerge(
			Layer.mergeAll(
				isolatedDatabaseLayer("sandbox_replay"),
				dispatcherLayer,
				unusedKernelWorkflowReferencesLayer,
				Layer.mock(SandboxWorkflowReferenceRepository)({}),
				hotSwapArtifactsLayer,
				hotSwapResolverLayer,
				runtimeSandboxLayer((input) => {
					let value = "completed:active-v2";
					if (input.compiledCode === historicalContent) {
						value = input.executionId.endsWith("-replay-0")
							? "pending:pinned-v1"
							: "completed:pinned-v1";
					}
					return Effect.succeed({
						value,
						logs: [],
						inline: [],
						error: null,
						success: true,
						harvest: null,
						pendingInline: [],
						executionId: input.executionId,
						timing: { totalMs: 1, executionMs: 1 },
					});
				}),
			),
		),
	),
)((test) => {
	test.effect(
		"executes pinned content across a shell pending replay after an active hot swap",
		() => {
			const payload = {
				context: {},
				executionId: "execution-id",
				scriptId: historicalScriptId,
				subject: { type: "system" as const },
			};

			return Effect.gen(function* () {
				const pinned = yield* (yield* SandboxWorkflowPinning).resolvePayload(payload, "active");
				const principal = {
					providerId: null,
					pluginRevision: null,
					subject: pinned.subject,
					scriptId: pinned.scriptId,
					scriptSlug: historical.slug,
					metadata: historical.metadata,
					contentHash: historical.contentHash,
				};
				const pending = yield* executeSandboxReplay({
					principal,
					lane: "interactive",
					...queuedReplay,
					context: pinned.context,
					executionId: "execution-id-replay-0",
				});
				expect(pending.value).toBe("pending:pinned-v1");

				yield* (yield* ActiveScript).activate(activeScriptId);
				const replayed = yield* executeSandboxReplay({
					principal,
					lane: "interactive",
					...queuedReplay,
					context: pinned.context,
					executionId: "execution-id-replay-1",
				});
				const runs = yield* (yield* RecordedRuns).runs;
				const executedContent = runs.map((run) => run.compiledCode);
				expect(replayed.value).toBe("completed:pinned-v1");
				expect(executedContent).toEqual([historicalContent, historicalContent]);
				expect(runs.map((run) => run.principal.contentHash)).toEqual([
					historical.contentHash,
					historical.contentHash,
				]);
				expect(yield* (yield* RecordedRuns).reserved).toEqual(["interactive", "interactive"]);
				expect(replayed).toMatchObject({ recovery: recoveryIdentity("execution-id-replay-1") });
				expect(executedContent).not.toContain(replacementContent);
			});
		},
		testTimeout,
	);
});

const queuedScriptId = SandboxScriptId.make("queued-script-id");
const kernelScriptId = SandboxScriptId.make("kernel-script-id");
const queuedCode = "queued-version";
const kernelCode = "kernel-version";
const queuedContentHash = sha256Hex(queuedCode);
const kernelContentHash = sha256Hex(kernelCode);
const queuedRepositoryLayer = scriptRepositoryLayer((scriptId) => ({
	id: scriptId,
	compiledFormat: 1,
	metadata: { runtimeImports: [] },
	providerId: scriptId === queuedScriptId ? "provider-id" : null,
	compiledCode: scriptId === queuedScriptId ? queuedCode : kernelCode,
	contentHash: scriptId === queuedScriptId ? queuedContentHash : kernelContentHash,
}));
const queuedArtifactsLayer = compiledArtifactsLayer(queuedRepositoryLayer);

layer(
	Layer.mergeAll(
		dispatcherLayer,
		unusedKernelWorkflowReferencesLayer,
		queuedArtifactsLayer,
		runtimeSandboxLayer((input) =>
			Effect.succeed({
				logs: [],
				inline: [],
				error: null,
				success: true,
				harvest: null,
				pendingInline: [],
				value: "queued-result",
				executionId: input.executionId,
				timing: { totalMs: 1, executionMs: 1 },
			}),
		),
	),
)((test) => {
	test.effect(
		"executes the exact queued row and preserves provider identity",
		() =>
			Effect.gen(function* () {
				const result = yield* executeSandboxReplay({
					lane: "interactive",
					...queuedReplay,
					context: {},
					executionId: "execution-id",
					principal: {
						scriptSlug: "queued",
						pluginRevision: null,
						scriptId: queuedScriptId,
						subject: { type: "system" },
						contentHash: queuedContentHash,
						metadata: { runtimeImports: [] },
						providerId: SandboxProviderId.make("provider-id"),
					},
				});
				yield* executeSandboxReplay({
					lane: "interactive",
					...queuedReplay,
					context: {},
					executionId: "kernel-execution-id",
					principal: {
						providerId: null,
						scriptSlug: "kernel",
						pluginRevision: null,
						scriptId: kernelScriptId,
						subject: { type: "system" },
						contentHash: kernelContentHash,
						metadata: { runtimeImports: [] },
					},
				});
				const runs = yield* (yield* RecordedRuns).runs;

				expect(runs.map((run) => run.compiledCode)).toEqual([queuedCode, kernelCode]);
				expect(runs.map((run) => run.principal.scriptId)).toEqual([queuedScriptId, kernelScriptId]);
				expect(runs.map((run) => run.principal)).toMatchObject([
					{ providerId: "provider-id" },
					{ providerId: null },
				]);
				expect(runs.map((run) => run.principal.contentHash)).toEqual([
					queuedContentHash,
					kernelContentHash,
				]);
				expect(result.value).toBe("queued-result");
			}),
		testTimeout,
	);
});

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
		"durable_replay_pins_the_journal_it_is_given",
		() =>
			Effect.gen(function* () {
				const workflowExecutionId = testExecutionId("pinned-replay");
				const journal = [{ value: { output: "日本語" }, request: { ...inlineRequest, index: 0 } }];
				yield* executeSandboxReplay({
					lane: "interactive",
					...queuedReplay,
					journal,
					context: {},
					workflowExecutionId,
					principal: inlinePrincipal([]),
					executionId: `${workflowExecutionId}-replay-1`,
				});
				const pinned = (yield* (yield* RecordedRuns).runs).at(-1)?.replayJournal;
				assert(pinned !== undefined);
				expect(pinned.bytes).toBe(utf8ByteLength(yield* encodeJson(journal)));
				expect(yield* readPinnedJournal(pinned)).toEqual(journal);
			}),
		testTimeout,
	);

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

	test.effect(
		"durable_replay_reports_a_suspended_sidecar_recovery_as_a_typed_failure",
		() =>
			Effect.gen(function* () {
				const workflowExecutionId = testExecutionId("recovery-suspended");
				const runtime = stubRuntimeSandboxExecutor(() =>
					Effect.fail(new SidecarRecoverySuspended({ instance: "instance-1" })),
				);
				const exit = yield* executeSandboxReplay({
					lane: "interactive",
					...queuedReplay,
					context: {},
					workflowExecutionId,
					principal: inlinePrincipal([]),
					executionId: `${workflowExecutionId}-replay-0`,
				}).pipe(Effect.provideService(SandboxExecutor, runtime), Effect.exit);

				assertExitFails(exit, new SandboxRecoverySuspended({ instance: "instance-1" }));
			}),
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
