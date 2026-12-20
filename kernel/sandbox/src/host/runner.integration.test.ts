import { expect } from "bun:test";

import { hostFailure, hostSuccess } from "@ryot-io/plugin-backend-sdk/wire";
import type { WorkflowReplayJournalEntry } from "@ryot-io/plugin-backend-sdk/workflow/protocol";
import { compilePluginSandboxSourceEntries } from "@ryot-io/plugin-build/backend/plugins";
import { assert } from "@ryot-io/testing/assert";
import { anyOf, objectContaining, stringContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";
import { Base64 } from "effect/encoding";

import { SANDBOX_LIMITS } from "../protocol/limits";
import { SandboxInvocationResponseSchema, SandboxInvocationSchema } from "../protocol/messages";
import { SandboxSidecarClient } from "./client";
import { compileTestScript } from "./compile.test-support";
import { decodedHostCallArgs, encodeJson } from "./host-call-args.test-support";
import type { SandboxInlineDurableHost } from "./invocation";
import { emptyPinnedJournal, memoryPinnedJournal } from "./pinned-journal.test-support";
import {
	defineNativeScript,
	runNative,
	runNativeOutcome,
	type RunnerCompiled,
	runnerNativeLayer,
} from "./runner-native.test-support";

const durableSource = defineNativeScript(
	`(input, host, execution) => Effect.gen(function* () {
  if (input.mode === "detached") { host.getCachedValue("detached"); return null; }
  if (input.mode === "parallel") {
    return yield* Effect.all([host.getCachedValue("first"), host.getCachedValue("second")], { concurrency: "unbounded" });
  }
  const first = yield* host.getCachedValue("first").pipe(Effect.catch(() => Effect.succeed("caught-pending")));
  const second = yield* host.getCachedValue("second").pipe(Effect.catch((error) => Effect.succeed({ message: error.message, data: error.data })));
  return { first, second, startedAt: execution.startedAt };
})`,
	{ kind: "operation", input: "Schema.Struct({ mode: Schema.String })" },
);

const cachedRequest = (index: number, key: string) => ({
	index,
	kind: "host" as const,
	name: "getCachedValue",
	args: { args: [key], capability: "getCachedValue" as const },
});

const uncheckedDefinition = (compiled: RunnerCompiled, run: string) => ({
	...compiled,
	javascript: `import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
export default { definitionType: "ryot:sandbox-script", manifest: { kind: "operation", name: "Native runner", slug: "native-runner" }, input: Schema.Struct({ value: Schema.Unknown }), output: Schema.Number, run: ${run} };`,
});

const runtimeDefinition = (compiled: RunnerCompiled, run: string, topLevel = "") => ({
	...compiled,
	javascript: `import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
${topLevel}
export default { definitionType: "ryot:sandbox-script", manifest: { kind: "${compiled.manifest.kind}", name: "Native runner", slug: "native-runner" }, input: Schema.Unknown, output: Schema.Unknown, run: ${run} };`,
});

layer(runnerNativeLayer, { excludeTestServices: true })((test) => {
	test.effect(
		"encodes transformed public operation output before returning its changes",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileTestScript(`
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperationContract } from "@ryot-io/plugin-kit/operations";
import { PluginPackageId } from "@ryot-io/plugin-kit/schema";

const contract = defineOperationContract({
  operationSlug: "increment",
  input: Schema.FiniteFromString,
  output: Schema.FiniteFromString,
  packageId: PluginPackageId.make("test/fixture"),
});
export default defineOperation({
  contract,
  name: "Increment",
  public: {
    auth: "user", demoAccess: "allowed", title: "Increment", description: "Increment a count",
    hints: { idempotent: true, destructive: false },
  },
  run: (input) => Effect.succeed({ output: input + 1, changes: {} }),
});`);
				const { response } = yield* runNative(compiled, "7");
				assert(response.success);
				expect(response.value).toEqual({ output: "8", changes: {} });
				const durable = yield* runNative(compiled, "7", {
					workflowExecutionId: "increment-workflow",
				});
				assert(durable.response.success);
				expect(durable.response.value).toMatchObject({
					state: "completed",
					output: { output: "8", changes: {} },
				});
			}),
		testTimeout,
	);

	test.effect(
		"preserves pending, committed replay, and identity failures for an SDK root workflow without selected functions",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileTestScript(`
import { defineOperationReference, defineWorkflow, defineWorkflowReference, Effect } from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";
const activity = defineOperationReference({ operationSlug: "root-activity", input: Schema.Struct({ count: Schema.FiniteFromString }), output: Schema.FiniteFromString });
const child = defineWorkflowReference({ workflowSlug: "root-child", input: Schema.Struct({ count: Schema.Number }), output: Schema.Number });
export default defineWorkflow({
  name: "SDK root workflow",
  slug: "sdk-root-workflow",
  input: Schema.Struct({ count: Schema.Number }),
  output: Schema.Struct({ activity: Schema.Number, child: Schema.Number, startedAt: Schema.String }),
  run: (input, replay, _checkpoint, execution) => Effect.gen(function* () {
    const activityValue = yield* replay.activity("load-count", activity, { count: input.count });
    const childValue = yield* replay.child("double-count", child, { count: activityValue });
    const startedAt = execution.startedAt;
    if (startedAt === undefined) return yield* Effect.fail("Missing pinned workflow start");
    return { output: { activity: activityValue, child: childValue, startedAt } };
  }),
});`);
				const client = yield* SandboxSidecarClient;
				const withoutSelectedFunctions: SandboxSidecarClient["Service"] = {
					connect: (settings) =>
						client.connect(settings).pipe(
							Effect.map((connection) => ({
								...connection,
								send: Effect.fnUntraced(function* (
									frame: Parameters<typeof connection.send>[0],
									released?: () => void,
								) {
									if (frame.type !== "run") {
										return yield* connection.send(frame, released);
									}
									const invocation = yield* Schema.decodeUnknownEffect(SandboxInvocationSchema)(
										frame.input,
									).pipe(Effect.orDie);
									const input = yield* Schema.decodeUnknownEffect(Schema.Json)({
										...invocation,
										apiFunctions: [],
									}).pipe(Effect.orDie);
									return yield* connection.send({ ...frame, input });
								}),
							})),
						),
				};
				const options = { workflowExecutionId: "sdk-root-parent" };
				const run = (journal: ReadonlyArray<WorkflowReplayJournalEntry>, count = 7) =>
					Effect.flatMap(memoryPinnedJournal(journal), (replayJournal) =>
						runNative(compiled, { count }, { ...options, replayJournal }),
					).pipe(Effect.provideService(SandboxSidecarClient, withoutSelectedFunctions));
				const activityRequest = {
					index: 0,
					name: "load-count",
					kind: "activity" as const,
					args: { input: { count: "7" }, scriptSlug: "root-activity" },
				};
				const childRequest = {
					index: 1,
					name: "double-count",
					kind: "child" as const,
					args: { input: { count: 8 }, workflowSlug: "root-child" },
				};

				const journal: WorkflowReplayJournalEntry[] = [
					{ value: "8", request: activityRequest },
					{ value: 16, request: childRequest },
				];
				for (const prefixLength of [0, 1, 2]) {
					const result = yield* run(journal.slice(0, prefixLength));
					assert(result.response.success);
					expect(result.response.value).toEqual(
						prefixLength === 2
							? {
									journalLength: 2,
									state: "completed",
									requests: [activityRequest, childRequest],
									output: { child: 16, activity: 8, startedAt: "2026-08-06T00:00:00.000Z" },
								}
							: {
									state: "pending",
									journalLength: prefixLength,
									requests: [activityRequest, childRequest].slice(0, prefixLength + 1),
								},
					);
					expect(result.inline).toEqual([]);
					expect(result.controls.filter((name) => name !== "journalRead")).toEqual([]);
					if (prefixLength > 0) {
						expect(result.controls.length).toBeGreaterThan(0);
					}
				}
				for (const request of [
					{ ...activityRequest, name: "different-name" },
					{ ...activityRequest, args: { ...activityRequest.args, scriptSlug: "different-target" } },
					{ ...activityRequest, args: { ...activityRequest.args, input: { count: "9" } } },
				]) {
					const result = yield* run([{ request, value: 8 }]);
					expect(result.response).toEqual<unknown>(
						objectContaining({
							success: true,
							value: objectContaining({
								state: "failed",
								journalLength: 1,
								requests: [activityRequest],
								error: stringContaining("Sandbox workflow journal identity mismatch at index 0"),
							}),
						}),
					);
				}
				const changedInput = yield* run(journal, 9);
				expect(changedInput.response).toEqual<unknown>(
					objectContaining({
						success: true,
						value: objectContaining({
							state: "failed",
							journalLength: 2,
							error: stringContaining("Sandbox workflow journal identity mismatch at index 0"),
						}),
					}),
				);
				for (const index of [0, 1]) {
					const invalidOutput = yield* run(
						journal.map((entry, entryIndex) =>
							entryIndex === index
								? { request: entry.request, value: "invalid recorded number" }
								: entry,
						),
					);
					expect(invalidOutput.response).toEqual<unknown>(
						objectContaining({
							success: true,
							value: objectContaining({
								state: "failed",
								journalLength: 2,
								error: stringContaining("Expected number"),
								requests: [activityRequest, childRequest].slice(0, index + 1),
							}),
						}),
					);
				}
			}),
		testTimeout,
	);

	test.effect(
		"keeps ordinary executions from acquiring the private journal through a selected function name",
		() =>
			Effect.gen(function* () {
				const root = yield* compileTestScript(
					defineNativeScript("() => Effect.succeed({ output: null })", { kind: "workflow" }),
				);
				const unavailable = yield* runNative(root, {});
				expect(unavailable.response).toEqual<unknown>(
					objectContaining({
						success: false,
						error: objectContaining({
							phase: "execute",
							message: stringContaining("host.replayJournal is not a function"),
						}),
					}),
				);
				expect(unavailable.controls).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"preserves determinism through the workflow guard and dependency wrapper",
		() =>
			Effect.gen(function* () {
				{
					const compiled = yield* compileTestScript(
						defineNativeScript("() => Effect.succeed(null)", { kind: "operation" }),
					);
					const options = { workflowExecutionId: "deterministic-workflow" };
					for (const [expression, message] of [
						["Date.call(undefined)", "Date()"],
						["Reflect.construct(Date, [])", "new Date()"],
						["Math.random.apply(Math)", "Math.random"],
						["crypto.randomUUID.call(crypto)", "crypto.randomUUID"],
						["crypto.getRandomValues.call(crypto, new Uint8Array(1))", "crypto.getRandomValues"],
						["performance.now.apply(performance)", "performance.now"],
					] as const) {
						const top = runtimeDefinition(
							compiled,
							"() => Effect.succeed(null)",
							`const captured = ${expression};`,
						);
						expect((yield* runNative(top, {}, options)).response).toEqual<unknown>(
							objectContaining({
								success: false,
								error: objectContaining({ phase: "load", message: stringContaining(message) }),
							}),
						);
						const body = runtimeDefinition(compiled, `() => Effect.sync(() => ${expression})`);
						expect((yield* runNative(body, {}, options)).response).toEqual<unknown>(
							objectContaining({
								success: false,
								error: objectContaining({ phase: "execute", message: stringContaining(message) }),
							}),
						);
					}
					const deterministic = runtimeDefinition(
						compiled,
						`() => Effect.succeed(null).pipe(Effect.map(() => ({
  now: savedNow.call(Date), iso: new savedDate("2024-01-01T00:00:00.000Z").toISOString(),
  parsed: savedDate.parse("2024-01-01T00:00:00.000Z"), utc: savedDate.UTC(2024, 0, 1)
})))`,
						"const savedDate = Date; const savedNow = Date.now;",
					);
					expect((yield* runNative(deterministic, {}, options)).response).toMatchObject({
						success: true,
						value: {
							state: "completed",
							output: {
								now: 0,
								utc: 1_704_067_200_000,
								parsed: 1_704_067_200_000,
								iso: "2024-01-01T00:00:00.000Z",
							},
						},
					});
					const temporal = runtimeDefinition(
						compiled,
						'() => Effect.sync(() => { const temporal = Reflect.get(globalThis, "Temporal"); if (temporal?.Now) return temporal.Now.instant.call(temporal.Now); return "absent"; })',
					);
					const temporalResult = yield* runNative(temporal, {}, options);
					if (temporalResult.response.success) {
						expect(temporalResult.response.value).toMatchObject({
							output: "absent",
							state: "completed",
						});
					} else {
						expect(temporalResult.response.error).toEqual<unknown>(
							objectContaining({ phase: "execute", message: stringContaining("Temporal.Now") }),
						);
					}
				}
				{
					const compiled = yield* compileTestScript(
						defineNativeScript("() => Effect.succeed(null)"),
					);
					const ordinary = runtimeDefinition(
						compiled,
						"() => Effect.sync(() => ({ id: crypto.randomUUID(), now: Date.now() > 0, random: Math.random() >= 0, monotonic: performance.now() >= 0 }))",
					);
					const first = yield* runNative(ordinary, {});
					const second = yield* runNative(ordinary, {});
					expect(first.response).toMatchObject({
						success: true,
						value: { now: true, random: true, monotonic: true },
					});
					expect(second.response).toMatchObject({
						success: true,
						value: { now: true, random: true, monotonic: true },
					});
					assert(first.response.success && second.response.success);
					expect(first.response.value).not.toEqual(second.response.value);
					const clock = yield* compileTestScript(
						defineNativeScript(
							`() => Effect.gen(function* () {
  const before = yield* Clock.currentTimeMillis;
  const start = yield* Clock.monotonicTimeNanos;
  yield* Effect.sleep("1 millis");
  return { before, after: yield* Clock.currentTimeMillis, elapsed: (yield* Clock.monotonicTimeNanos) > start };
})`,
							{ imports: 'import { Clock } from "@ryot-io/plugin-kit/effect";' },
						),
					);
					expect((yield* runNative(clock, {})).response).toMatchObject({
						success: true,
						value: {
							output: { elapsed: true, after: 1_785_974_400_000, before: 1_785_974_400_000 },
						},
					});
				}
				{
					const compiled = yield* compileTestScript(
						defineNativeScript(
							`(_input, host) => createYoutubeMusicClient(host, undefined, {
  retrievePlayer: false, retrieveInnertubeConfig: false,
}).pipe(Effect.map((client) => String(client.session.context.client.visitorData)))`,
							{
								output: "Schema.String",
								imports:
									'import { createYoutubeMusicClient } from "@ryot-io/plugin-backend-sdk/youtubei";',
							},
						),
					);
					const first = yield* runNative(compiled, {}, { workflowExecutionId: "youtubei-replay" });
					const second = yield* runNative(compiled, {}, { workflowExecutionId: "youtubei-replay" });
					const other = yield* runNative(compiled, {}, { workflowExecutionId: "youtubei-other" });
					expect(first.response).toEqual<unknown>(
						objectContaining({
							success: true,
							value: objectContaining({ state: "completed", output: { output: anyOf(String) } }),
						}),
					);
					expect(second.response).toMatchObject({ success: true, value: { state: "completed" } });
					expect(other.response).toMatchObject({ success: true, value: { state: "completed" } });
					assert(first.response.success && second.response.success && other.response.success);
					expect(second.response.value).toEqual(first.response.value);
					expect(other.response.value).not.toEqual(first.response.value);
				}
			}),
		testTimeout,
	);

	test.effect(
		"keeps the workflow date guard across approved dependency calls",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileTestScript(
					defineNativeScript(
						`(_input, host) => createYoutubeMusicClient(host, undefined, {
  retrievePlayer: false, retrieveInnertubeConfig: false,
}).pipe(Effect.flatMap(() => Effect.sync(() => new Date().toISOString())))`,
						{
							output: "Schema.String",
							imports:
								'import { createYoutubeMusicClient } from "@ryot-io/plugin-backend-sdk/youtubei";',
						},
					),
				);
				const { response } = yield* runNative(
					compiled,
					{},
					{ workflowExecutionId: "youtubei-date-guard" },
				);
				expect(response).toEqual<unknown>(
					objectContaining({
						success: false,
						error: objectContaining({ phase: "execute", message: stringContaining("new Date()") }),
					}),
				);
			}),
		testTimeout,
	);

	test.effect(
		"rejects decoded ranges longer than requested",
		() =>
			Effect.gen(function* () {
				const artifact = yield* compileTestScript(
					defineNativeScript(
						"() => readArtifactRange(0, 4).pipe(Effect.map((range) => range.bytes.length))",
						{
							imports:
								'import { readArtifactRange } from "@ryot-io/plugin-backend-sdk/filesystem";',
						},
					),
				);
				for (const bytes of [4, 5]) {
					const { response } = yield* runNative(
						artifact,
						{},
						{
							filesystem: { artifact: true },
							reply: (frame) =>
								Effect.succeed(
									frame.name === "artifactReadRange"
										? {
												status: "success",
												value: { size: 8, offset: 0, data: Base64.encode(new Uint8Array(bytes)) },
											}
										: undefined,
								),
						},
					);
					if (bytes === 4) {
						expect(response).toMatchObject({ success: true, value: { output: 4 } });
					} else {
						expect(response).toEqual<unknown>(
							objectContaining({
								success: false,
								error: objectContaining({
									message: stringContaining("Sandbox artifact range length is invalid"),
								}),
							}),
						);
					}
				}

				const journal = yield* compileTestScript(
					defineNativeScript('(input, host) => host.getCachedValue("recorded")', {
						kind: "operation",
					}),
				);
				const recorded = {
					workflowExecutionId: "oversized-journal-range",
					replayJournal: yield* memoryPinnedJournal([
						{ request: cachedRequest(0, "recorded"), value: { value: "ok", state: "success" } },
					]),
				} as const;
				expect((yield* runNative(journal, {}, recorded)).response).toMatchObject({
					success: true,
					value: { state: "completed", output: { output: "ok" } },
				});
				const { response, controls } = yield* runNative(
					journal,
					{},
					{
						...recorded,
						reply: (frame) =>
							Effect.gen(function* () {
								if (frame.name !== "journalRead") {
									return undefined;
								}
								const args = yield* Schema.decodeUnknownEffect(
									Schema.Struct({ length: Schema.Finite, offset: Schema.Finite }),
								)(yield* decodedHostCallArgs(frame.args)).pipe(Effect.orDie);
								return {
									status: "success",
									value: {
										offset: args.offset,
										totalBytes: args.offset + args.length,
										data: Base64.encode(new Uint8Array(args.length + 1)),
									},
								} as const;
							}),
					},
				);
				expect(response).toMatchObject({ success: true, value: { state: "failed" } });
				expect(controls).toEqual(["journalRead"]);
			}),
		testTimeout,
	);

	test.effect(
		"freezes fibers and pauses only script time during inline settlement",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileTestScript(
					defineNativeScript(
						`(_input, host) => Effect.gen(function* () {
  const ran: string[] = [];
  queueMicrotask(() => ran.push("microtask"));
  setTimeout(() => ran.push("timer"), 0);
  yield* Effect.forkChild(Effect.sleep("1 millis").pipe(Effect.tap(() => Effect.sync(() => ran.push("fiber")))));
  const value = yield* host.getCachedValue("frozen");
  return { value, ran: [...ran] };
})`,
						{ kind: "operation" },
					),
				);
				let settled = 0;
				const result = yield* runNative(
					compiled,
					{},
					{
						lane: "background",
						workflowExecutionId: "freeze-test",
						inlineDurableHost: {
							capabilities: ["getCachedValue"],
							settle: (requests) =>
								Effect.sleep("100 millis").pipe(
									Effect.map(() => {
										settled++;
										return requests.map(() => ({ value: "settled", state: "success" as const }));
									}),
								),
						},
					},
				);
				expect(settled).toBe(1);
				expect(result.response).toMatchObject({
					success: true,
					value: { state: "completed", output: { output: { ran: [], value: "settled" } } },
				});
				expect(result.inline).toHaveLength(1);
				expect(result.controls).toEqual(["inlineBatch"]);
			}),
		testTimeout,
	);

	test.effect(
		"passes saved checkpoint state into a fresh isolate",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileTestScript(`
import { defineWorkflow, Effect } from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";
export default defineWorkflow({ name: "Checkpoint", slug: "checkpoint", input: Schema.Null, output: Schema.Int,
  checkpoint: Schema.Struct({ next: Schema.Int }),
  run: (_input, step, checkpoint) => checkpoint === null ? step.save({ next: 4 }) : Effect.succeed({ output: checkpoint.next })
});`);
				const first = yield* runNative(compiled, null, { workflowExecutionId: "checkpoint" });
				expect(first.response).toMatchObject({
					success: true,
					value: { requests: [], journalLength: 0, state: "checkpoint", checkpoint: { next: 4 } },
				});
				const resumed = yield* runNative(compiled, null, {
					checkpoint: { next: 4 },
					workflowExecutionId: "checkpoint-next",
				});
				expect(resumed.response).toMatchObject({
					success: true,
					value: { output: 4, requests: [], journalLength: 0, state: "completed" },
				});
			}),
		testTimeout,
	);

	test.effect(
		"preserves validation, manifests, and failure phases for definitions",
		() =>
			Effect.gen(function* () {
				{
					for (const kind of ["operation", "workflow", "automation"] as const) {
						const compiled = yield* compileTestScript(
							defineNativeScript(
								{
									operation: "() => Effect.succeed(42)",
									automation: "() => Effect.succeed({})",
									workflow: "() => Effect.succeed({ output: 42 })",
								}[kind],
								{ kind },
							),
						);
						const context =
							kind === "automation"
								? {
										automation: {
											runId: "run-1",
											executionUserId: null,
											triggerId: "trigger-1",
											hookSlug: "signal-hook",
											occurredAt: "2026-08-06T00:00:00.000Z",
											payload: {
												properties: {},
												operation: "emit",
												actorUserId: null,
												category: "signal",
												resource: "signal",
												signalSchemaPluginId: null,
												signalSchemaSlug: "changed",
											},
											causation: {
												depth: 0,
												source: "api",
												parentRunId: null,
												lane: "interactive",
												executionId: "root",
												parentTriggerId: null,
												rootExecutionId: "root",
												initiator: { id: null, kind: "system" },
											},
										},
									}
								: {};
						const { response } = yield* runNative(
							compiled,
							context,
							kind === "workflow" ? { workflowExecutionId: "definition-kind" } : {},
						);
						expect(response, yield* encodeJson(response)).toMatchObject({
							success: true,
							value: {
								automation: {},
								operation: { output: 42 },
								workflow: { output: 42, state: "completed" },
							}[kind],
						});
					}
					const provider = yield* compileTestScript(`
import { defineProvider } from "@ryot-io/plugin-backend-sdk/provider";
import { Effect } from "@ryot-io/plugin-kit/effect";
export default defineProvider({
  slug: "native-provider", entitySchema: "record", name: { key: "test.native" }, information: { source: "native" },
  operations: {
    details: () => Effect.die("unused"),
    search: input => Effect.succeed({ items: [{ title: input.query, externalId: "result-1" }] }),
  },
});`);
					expect(
						(yield* runNative(provider, { operation: "search", input: { query: "native result" } }))
							.response,
					).toMatchObject({
						success: true,
						value: { items: [{ title: "native result", externalId: "result-1" }] },
					});
					for (const context of [
						{ operation: "resolve", input: { value: "id" } },
						{ query: "native result" },
					]) {
						expect((yield* runNative(provider, context)).response).toMatchObject({
							success: false,
							error: { phase: "input" },
						});
					}
				}
				{
					const compiled = yield* compileTestScript(
						defineNativeScript("(input) => Effect.succeed(input.value)", {
							output: "Schema.Number",
							input: "Schema.Struct({ value: Schema.Number })",
						}),
					);
					const outputInvalid = uncheckedDefinition(
						compiled,
						"(input) => Effect.succeed(input.value)",
					);
					expect((yield* runNative(compiled, { value: 42 })).response).toMatchObject({
						success: true,
						value: { output: 42 },
					});
					expect((yield* runNative(compiled, {})).response).toMatchObject({
						success: false,
						error: { phase: "input" },
					});
					expect((yield* runNative(outputInvalid, { value: "wrong" })).response).toMatchObject({
						success: false,
						error: { phase: "output" },
					});
					for (const [run, message] of [
						["() => Promise.resolve(true)", "Sandbox definition must return an Effect"],
						['() => Effect.fail("expected typed failure")', "expected typed failure"],
						['() => Effect.sync(() => { throw new Error("expected defect"); })', "expected defect"],
					] as const) {
						const failed = uncheckedDefinition(compiled, run);
						expect((yield* runNative(failed, { value: 1 })).response).toEqual<unknown>(
							objectContaining({
								success: false,
								error: objectContaining({ phase: "execute", message: stringContaining(message) }),
							}),
						);
					}
					const nonJson = uncheckedDefinition(compiled, "() => Effect.succeed(Infinity)");
					expect((yield* runNative(nonJson, { value: 1 })).response).toMatchObject({
						success: false,
						error: { phase: "output" },
					});
				}
				{
					const compiled = yield* compileTestScript(
						defineNativeScript("() => Effect.succeed(null)"),
					);
					for (const manifest of [
						{ ...compiled.manifest, slug: "different-slug" },
						{ ...compiled.manifest, name: "Different name" },
						{ ...compiled.manifest, kind: "fold" as const },
					]) {
						const result = yield* runNative({ ...compiled, manifest }, {});
						expect(result.response).toMatchObject({
							success: false,
							error: {
								phase: "load",
								message: "Compiled sandbox manifest does not match persisted metadata",
							},
						});
					}
					const functionModule = { ...compiled, javascript: "export default () => 42;" };
					expect((yield* runNative(functionModule, {})).response).toMatchObject({
						success: false,
						error: { phase: "load" },
					});
					const authoredCapabilities = runtimeDefinition(compiled, "() => Effect.succeed(null)");
					expect(
						(yield* runNative(
							{
								...authoredCapabilities,
								javascript: authoredCapabilities.javascript.replace(
									'kind: "operation"',
									'capabilities: [], kind: "operation"',
								),
							},
							{},
						)).response,
					).toMatchObject({ success: false, error: { phase: "load" } });
				}
			}),
		testTimeout,
	);

	test.effect(
		"loads the shared language catalog in the data snapshot",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileTestScript(
					defineNativeScript(
						'() => Effect.succeed({ stored: canonicalLanguageCode("fre"), vendor: languageCodeForIso6393("fr"), name: languageName("fr") })',
						{
							imports:
								'import { canonicalLanguageCode, languageCodeForIso6393, languageName } from "@ryot-io/plugin-kit/languages";',
						},
					),
				);
				expect((yield* runNative(compiled, {})).response).toMatchObject({
					success: true,
					value: { output: { stored: "fr", vendor: "fra", name: "French" } },
				});
			}),
		testTimeout,
	);

	test.effect(
		"preserves Effect and RyotQL alias identity",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileTestScript(
					defineNativeScript(
						'() => Effect.succeed(Effect === Reflect.get(PluginRuntime, "Effect") && sdkTable === pluginTable && sdkParameterFields === pluginParameterFields && typeof reportingGroupingExpression === "function" && typeof librarySearchQuery === "function")',
						{
							imports: `import * as PluginRuntime from "@ryot-io/plugin-kit/effect";
import { table as sdkTable, reportingParameterFields as sdkParameterFields } from "@ryot-io/plugin-kit/ryotql";
import { table as pluginTable, reportingParameterFields as pluginParameterFields, reportingGroupingExpression, librarySearchQuery } from "@ryot-io/plugin-kit/ryotql";`,
						},
					),
				);
				expect((yield* runNative(compiled, {})).response).toMatchObject({
					success: true,
					value: { output: true },
				});
			}),
		testTimeout,
	);

	test.effect(
		"bounds output and console diagnostics",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileTestScript(
					defineNativeScript(
						`(input) => Effect.sync(() => {
  if (input.mode === "output") return "x".repeat(${SANDBOX_LIMITS.execution.resultBytes + 1});
  for (let i = 0; i < ${SANDBOX_LIMITS.logs.entryCount + 10}; i++) console.log(i);
  return null;
})`,
						{ input: "Schema.Struct({ mode: Schema.String })" },
					),
				);
				expect((yield* runNative(compiled, { mode: "output" })).response).toMatchObject({
					success: false,
					error: { phase: "output" },
				});
				const { response } = yield* runNative(compiled, { mode: "logs" });
				expect(response.success).toBe(true);
				expect(response.logs).toContain("[sandbox logs truncated]");
				expect(response.logs.length).toBeLessThanOrEqual(SANDBOX_LIMITS.logs.entryCount + 1);
			}),
		testTimeout,
	);

	test.effect(
		"preserves authored frames and sanitized diagnostics for compiled defects",
		() =>
			Effect.gen(function* () {
				const compiled =
					yield* compileTestScript(`import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";

export default defineOperation({
  name: "Authored defect",
  slug: "authored-defect",
  input: Schema.Struct({}),
  output: Schema.Null,
  run: () => Effect.sync(() => {
    throw new Error("native-runner-execution native-runner-script file:///sandbox/private https://secret.invalid/token data:text/javascript;base64,secret");
  }),
});`);
				const { response } = yield* runNative(compiled, {});
				assert(!response.success);
				expect(response.error).toEqual<unknown>(
					objectContaining({
						line: 10,
						phase: "execute",
						column: anyOf(Number),
						stack: stringContaining("    at script.ts:10:"),
						message: "[redacted] [redacted] [internal] [external URL] script.ts",
					}),
				);
				expect(response.error.column).toBeGreaterThan(0);
				expect(yield* encodeJson(response.error)).not.toContain("native-runner-execution");
				expect(yield* encodeJson(response.error)).not.toContain("native-runner-script");
				expect(yield* encodeJson(response.error)).not.toContain("secret.invalid");
				expect(yield* encodeJson(response.error)).not.toContain("file://");
				expect(yield* encodeJson(response.error)).not.toContain("ryot-module:");
				expect(yield* encodeJson(response.error)).not.toContain("ryot-runtime:");
				expect(yield* encodeJson(response.error)).not.toContain("data:text/javascript");
				expect(yield* encodeJson(response.error)).not.toMatch(/[a-f0-9]{64}/);
			}),
		testTimeout,
	);

	test.effect(
		"keeps failure diagnostics structured when script code poisons built-in prototypes",
		() =>
			Effect.gen(function* () {
				const poisons = [
					["Array.prototype", '"join"'],
					["Array.prototype", '"push"'],
					["Array.prototype", '"some"'],
					["String.prototype", '"split"'],
					["String.prototype", '"slice"'],
					["String.prototype", '"trim"'],
					["String.prototype", '"replace"'],
					["String.prototype", '"includes"'],
					["String.prototype", '"startsWith"'],
					["RegExp.prototype", '"exec"'],
					["RegExp.prototype", '"test"'],
					["RegExp.prototype", "Symbol.replace"],
					["Object.getPrototypeOf(Uint8Array.prototype)", '"subarray"'],
				] as const;
				for (const [owner, key] of poisons) {
					const compiled = yield* compileTestScript(
						defineNativeScript(
							`() => Effect.sync(() => {
  Reflect.defineProperty(${owner}, ${key}, { value: () => undefined });
  throw new Error("native-runner-execution file:///sandbox/private " + "x".repeat(100000));
})`,
							{ output: "Schema.Null" },
						),
					);
					const { outcome } = yield* runNativeOutcome(compiled, {});
					const evidence = yield* encodeJson(outcome);
					expect(evidence).not.toContain("native-runner-execution");
					expect(evidence).not.toContain("sandbox/private");
					if (outcome.status === "completed") {
						const response = yield* Schema.decodeUnknownEffect(SandboxInvocationResponseSchema)(
							outcome.value,
						);
						assert(!response.success);
						expect(response.error.phase).toBe("execute");
					} else {
						expect(outcome).toMatchObject({ status: "failed", phase: "execution" });
					}
				}
			}),
		testTimeout,
	);

	test.effect(
		"preserves authored relative frames for multi-file compiled defects",
		() =>
			Effect.gen(function* () {
				const entry = "backend/scripts/entry.sandbox.ts";
				const outputs = yield* compilePluginSandboxSourceEntries(
					{
						"backend/helpers/failure.ts": `export const failAuthored = (depth = 16): never => {
  if (depth > 0) return failAuthored(depth - 1);
  throw new Error("nested authored defect");
};`,
						[entry]: `import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { failAuthored } from "../helpers/failure";
export default defineOperation({ name: "Mapped plugin defect", slug: "mapped-plugin-defect", input: Schema.Struct({}), output: Schema.Null, run: () => Effect.sync(failAuthored) });`,
					},
					[{ entry, kind: "operation" }],
				);
				const output = outputs[0];
				assert(output);
				assert(output.compiled.manifest.kind === "operation");
				const { response } = yield* runNative(
					{ ...output.compiled, manifest: output.compiled.manifest },
					{},
				);
				assert(!response.success);
				expect(response.error).toEqual<unknown>(
					objectContaining({
						line: 3,
						column: 9,
						phase: "execute",
						message: "nested authored defect",
						stack: stringContaining("    at backend/helpers/failure.ts:3:9"),
					}),
				);
				expect(response.error.stack?.split("\n").length).toBeGreaterThan(10);
				expect(response.error.stack).not.toContain("ryot-module:");
				expect(response.error.stack).not.toContain("ryot-runtime:");
			}),
		testTimeout,
	);

	test.effect(
		"preserves requests, failures, children, and detached work in durable replay",
		() =>
			Effect.gen(function* () {
				{
					const compiled = yield* compileTestScript(durableSource);
					for (const mode of ["caught", "parallel"]) {
						const { inline, response } = yield* runNative(
							compiled,
							{ mode },
							{ replayJournal: emptyPinnedJournal, workflowExecutionId: "durable-parent" },
						);
						expect(response).toMatchObject({
							success: true,
							value: {
								state: "pending",
								journalLength: 0,
								requests:
									mode === "parallel"
										? [cachedRequest(0, "first"), cachedRequest(1, "second")]
										: [cachedRequest(0, "first")],
							},
						});
						expect(inline).toEqual([]);
					}
				}
				{
					const compiled = yield* compileTestScript(durableSource);
					const journal: WorkflowReplayJournalEntry[] = [
						{ request: cachedRequest(0, "first"), value: { state: "success", value: "recorded" } },
						{
							request: cachedRequest(1, "second"),
							value: {
								state: "failure",
								error: {
									message: "Missing config",
									data: { keys: ["apiToken"], code: "missing-required-config" },
								},
							},
						},
					];
					let calls = 0;
					const { response, controls } = yield* runNative(
						compiled,
						{ mode: "replay" },
						{
							workflowExecutionId: "durable-parent",
							replayJournal: yield* memoryPinnedJournal(journal),
							functions: {
								getCachedValue: () =>
									Effect.sync(() => {
										calls++;
										return hostSuccess(null);
									}),
							},
						},
					);
					expect(response).toMatchObject({
						success: true,
						value: {
							journalLength: 2,
							state: "completed",
							output: {
								output: {
									first: "recorded",
									startedAt: "2026-08-06T00:00:00.000Z",
									second: {
										message: "Missing config",
										data: { keys: ["apiToken"], code: "missing-required-config" },
									},
								},
							},
						},
					});
					expect(calls).toBe(0);
					expect(controls.length).toBeGreaterThan(0);
					expect(controls.every((name) => name === "journalRead")).toBe(true);
				}
				{
					const compiled = yield* compileTestScript(durableSource);
					const uncaught = yield* compileTestScript(
						defineNativeScript('(_input, host) => host.getCachedValue("first")', {
							kind: "operation",
						}),
					);
					for (const request of [
						cachedRequest(0, "changed"),
						{ ...cachedRequest(0, "first"), name: "setCachedValue" },
					]) {
						const { response } = yield* runNative(
							uncaught,
							{},
							{
								workflowExecutionId: "durable-parent",
								replayJournal: yield* memoryPinnedJournal([
									{ request, value: { value: null, state: "success" } },
								]),
							},
						);
						expect(response).toMatchObject({
							success: true,
							value: { state: "failed", journalLength: 1, requests: [cachedRequest(0, "first")] },
						});
					}
					expect(
						(yield* runNative(
							compiled,
							{ mode: "detached" },
							{ workflowExecutionId: "durable-parent" },
						)).response,
					).toMatchObject({
						success: true,
						value: {
							state: "failed",
							error: "Sandbox body returned with detached or in-flight durable host work",
						},
					});
				}
				{
					const compiled = yield* compileTestScript(
						defineNativeScript("() => Effect.succeed(null)", { kind: "operation" }),
					);
					const target = runtimeDefinition(
						compiled,
						`(_input, host) => host.executeWorkflow("child", { workflowSlug: "child-workflow", input: Schema.Struct({ count: Schema.Number }), output: Schema.Number }, _input)`,
					);
					const invalidInput = yield* runNative(
						target,
						{ count: "wrong" },
						{ workflowExecutionId: "child-parent" },
					);
					expect(invalidInput.response).toEqual<unknown>(
						objectContaining({
							success: true,
							value: objectContaining({
								requests: [],
								state: "failed",
								error: stringContaining("executeWorkflow input is invalid"),
							}),
						}),
					);
					const pending = yield* runNative(
						target,
						{ count: 7 },
						{ workflowExecutionId: "child-parent" },
					);
					const request = {
						index: 0,
						name: "child",
						kind: "workflow-child" as const,
						args: { input: { count: 7 }, workflowSlug: "child-workflow" },
					};
					expect(pending.response).toMatchObject({
						success: true,
						value: { state: "pending", requests: [request] },
					});
					for (const value of [42, "wrong"]) {
						const replay = yield* runNative(
							target,
							{ count: 7 },
							{
								workflowExecutionId: "child-parent",
								replayJournal: yield* memoryPinnedJournal([
									{ request, value: { value, state: "success" } },
								]),
							},
						);
						expect(replay.response).toMatchObject({
							success: true,
							value:
								typeof value === "number"
									? { output: value, journalLength: 1, state: "completed" }
									: {
											state: "failed",
											error: stringContaining("Recorded workflow child output is invalid"),
										},
						});
						expect(replay.controls.every((name) => name === "journalRead")).toBe(true);
					}
					const invalidTarget = runtimeDefinition(
						compiled,
						'(_input, host) => host.executeWorkflow("", {}, {}).pipe(Effect.catch(error => Effect.succeed(error.data)))',
					);
					expect(
						(yield* runNative(invalidTarget, {}, { workflowExecutionId: "child-parent" })).response,
					).toMatchObject({
						success: true,
						value: {
							state: "completed",
							output: { operation: "executeWorkflow", code: "invalid-executable-target" },
						},
					});
					const typedFailure = runtimeDefinition(
						compiled,
						'() => Effect.fail({ message: "expected durable failure" })',
					);
					expect(
						(yield* runNative(typedFailure, {}, { workflowExecutionId: "child-parent" })).response,
					).toMatchObject({
						success: true,
						value: { requests: [], state: "failed", error: "expected durable failure" },
					});
					const defect = runtimeDefinition(
						compiled,
						'() => Effect.sync(() => { throw new Error("durable defect"); })',
					);
					expect(
						(yield* runNative(defect, {}, { workflowExecutionId: "child-parent" })).response,
					).toMatchObject({
						success: false,
						error: { phase: "execute", message: "durable defect" },
					});
				}
			}),
		testTimeout,
	);

	test.effect(
		"carries the boundary reason of an escaped durable failure in the failed envelope",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileTestScript(
					defineNativeScript(
						`(input, host) => input.mode === "plain"
  ? Effect.fail({ message: "plain failure" })
  : Effect.gen(function* () {
      for (let i = 0; i <= ${SANDBOX_LIMITS.hostCalls.http}; i++) {
        yield* host.httpCall("GET", "https://example.com/budget");
      }
    })`,
						{ kind: "operation", input: "Schema.Struct({ mode: Schema.String })" },
					),
				);
				const overCap = yield* runNative(
					compiled,
					{ mode: "http" },
					{
						workflowExecutionId: "durable-limit",
						replayJournal: yield* memoryPinnedJournal(
							Array.from({ length: SANDBOX_LIMITS.hostCalls.http }, (_, index) => ({
								value: { value: null, state: "success" as const },
								request: {
									index,
									name: "httpCall",
									kind: "host" as const,
									args: {
										capability: "httpCall" as const,
										args: ["GET", "https://example.com/budget"],
									},
								},
							})),
						),
					},
				);

				expect(overCap.response).toMatchObject({
					success: true,
					value: {
						state: "failed",
						kind: "script-failure",
						data: { operation: "httpCall", code: "execution-limit" },
					},
				});
				const plain = yield* runNative(
					compiled,
					{ mode: "plain" },
					{ replayJournal: emptyPinnedJournal, workflowExecutionId: "durable-plain" },
				);
				expect(plain.response).toMatchObject({
					success: true,
					value: { state: "failed", error: "plain failure" },
				});
				expect(plain.response).not.toHaveProperty("value.data");
			}),
		testTimeout,
	);

	test.effect(
		"keeps pending durable interrupts outside application catches",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileTestScript(
					defineNativeScript(
						`(_input, host) => host.getCachedValue("first").pipe(Effect.catch((error) =>
						error.message === "Missing config"
							? Effect.succeed({ message: error.message, data: error.data })
							: Effect.gen(function* () {
								yield* host.log([{ level: "error", message: "Pending durable catch ran" }]);
								return yield* Effect.sync(() => { throw new Error("Pending durable catch ran"); });
							}),
					))`,
						{ kind: "operation" },
					),
				);
				const caughtCalls: ReadonlyArray<unknown>[] = [];
				const functions = {
					log: (args: ReadonlyArray<unknown>) =>
						Effect.sync(() => {
							caughtCalls.push(args);
							return hostSuccess(null);
						}),
				};
				const pending = yield* runNative(
					compiled,
					{},
					{
						functions,
						replayJournal: emptyPinnedJournal,
						workflowExecutionId: "durable-catch-pending",
					},
				);
				expect(caughtCalls).toEqual([]);
				expect(pending.response).toMatchObject({
					success: true,
					value: { journalLength: 0, state: "pending", requests: [cachedRequest(0, "first")] },
				});

				const error = {
					message: "Missing config",
					data: { keys: ["apiToken"], code: "missing-required-config" },
				};
				const replay = yield* runNative(
					compiled,
					{},
					{
						functions,
						workflowExecutionId: "durable-catch-pending",
						replayJournal: yield* memoryPinnedJournal([
							{ request: cachedRequest(0, "first"), value: { error, state: "failure" } },
						]),
					},
				);
				expect(caughtCalls).toEqual([]);
				expect(replay.response).toMatchObject({
					success: true,
					value: { journalLength: 1, state: "completed", output: { output: error } },
				});
			}),
		testTimeout,
	);

	test.effect(
		"settles repeated inline calls past the native scheduler budget and replays them",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileTestScript(
					defineNativeScript(
						`(_input, host) => Effect.forEach(Array.from({ length: 200 }, (_, index) => index), (index) => host.getCachedValue(String(index)))`,
					),
				);
				const settled: number[] = [];
				const inlineDurableHost: SandboxInlineDurableHost = {
					capabilities: ["getCachedValue"],
					settle: (requests) =>
						Effect.sync(() =>
							requests.map((request) => {
								settled.push(request.index);
								return { value: request.index, state: "success" as const };
							}),
						),
				};
				const live = yield* runNative(
					compiled,
					{},
					{ inlineDurableHost, workflowExecutionId: "repeated-inline" },
				);
				const expected = Array.from({ length: 200 }, (_, index) => index);
				expect(settled).toEqual(expected);
				expect(live.response).toMatchObject({
					success: true,
					value: { state: "completed", output: { output: expected } },
				});
				expect(live.inline).toHaveLength(200);
				const replay = yield* runNative(
					compiled,
					{},
					{
						inlineDurableHost,
						workflowExecutionId: "repeated-inline",
						replayJournal: yield* memoryPinnedJournal(live.inline),
					},
				);
				expect(replay.response).toMatchObject({
					success: true,
					value: { state: "completed", journalLength: 200, output: { output: expected } },
				});
				expect(settled).toEqual(expected);
			}),
		testTimeout,
	);

	test.effect(
		"keeps inline success, failure, and committed replay evidence",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileTestScript(durableSource);
				const batches: string[][] = [];
				const inlineDurableHost: SandboxInlineDurableHost = {
					capabilities: ["getCachedValue"] as const,
					settle: (requests) =>
						Effect.sync(() => {
							batches.push(requests.map((request) => request.name));
							return requests.map((request) =>
								request.index === 0
									? { value: "inline-first", state: "success" as const }
									: {
											state: "failure" as const,
											error: {
												message: "Missing config",
												data: { keys: ["apiToken"], code: "missing-required-config" },
											},
										},
							);
						}),
				};
				const live = yield* runNative(
					compiled,
					{ mode: "replay" },
					{ inlineDurableHost, lane: "background", workflowExecutionId: "durable-parent" },
				);
				expect(batches).toEqual([["getCachedValue"], ["getCachedValue"]]);
				expect(live.response).toMatchObject({
					success: true,
					value: {
						journalLength: 0,
						state: "completed",
						output: { output: { first: "inline-first", second: { message: "Missing config" } } },
					},
				});
				expect(live.inline).toHaveLength(2);
				const replay = yield* runNative(
					compiled,
					{ mode: "replay" },
					{
						inlineDurableHost,
						lane: "background",
						workflowExecutionId: "durable-parent",
						replayJournal: yield* memoryPinnedJournal(live.inline),
					},
				);
				expect(replay.response).toMatchObject({
					success: true,
					value: { journalLength: 2, state: "completed" },
				});
				expect(replay.inline).toEqual([]);
				expect(batches).toHaveLength(2);
			}),
		testTimeout,
	);

	test.effect(
		"batches parallel calls and preserves large multibyte inline values",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileTestScript(durableSource);
				const value = '日本語\\"'.repeat(40_000);
				const batches: number[][] = [];
				const { inline, response } = yield* runNative(
					compiled,
					{ mode: "parallel" },
					{
						lane: "background",
						workflowExecutionId: "durable-parent",
						inlineDurableHost: {
							capabilities: ["getCachedValue"],
							settle: (requests) =>
								Effect.sync(() => {
									batches.push(requests.map((request) => request.index));
									return requests.map(() => ({ value, state: "success" as const }));
								}),
						},
					},
				);
				expect(batches).toEqual([[0, 1]]);
				expect(response).toMatchObject({
					success: true,
					value: { state: "completed", output: { output: [value, value] } },
				});
				expect(inline.map((entry) => entry.value)).toEqual([
					{ value, state: "success" },
					{ value, state: "success" },
				]);
			}),
		testTimeout,
	);

	test.effect(
		"reports every settled call when a failed parallel call stops its sibling",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileTestScript(durableSource);
				const { inline, response } = yield* runNative(
					compiled,
					{ mode: "parallel" },
					{
						lane: "background",
						workflowExecutionId: "durable-parent",
						inlineDurableHost: {
							capabilities: ["getCachedValue"],
							settle: (requests) =>
								Effect.succeed(
									requests.map(() => ({
										state: "failure" as const,
										error: { message: "Upstream timed out" },
									})),
								),
						},
					},
				);
				expect(inline).toHaveLength(2);
				expect(response).toMatchObject({
					success: true,
					value: {
						state: "failed",
						error: stringContaining("Upstream timed out"),
						requests: [cachedRequest(0, "first"), cachedRequest(1, "second")],
					},
				});
			}),
		testTimeout,
	);

	test.effect(
		"defers whole batches and rejects non-inline capabilities",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileTestScript(durableSource);
				let settlements = 0;
				for (const capabilities of [["getCachedValue"], ["setCachedValue"]] as const) {
					const before = settlements;
					const { inline, response } = yield* runNative(
						compiled,
						{ mode: "parallel" },
						{
							lane: "background",
							workflowExecutionId: "durable-parent",
							inlineDurableHost: {
								capabilities,
								settle: () =>
									Effect.sync(() => {
										settlements++;
										return null;
									}),
							},
						},
					);
					expect(response).toMatchObject({
						success: true,
						value: {
							state: "pending",
							requests: [cachedRequest(0, "first"), cachedRequest(1, "second")],
						},
					});
					expect(inline).toEqual([]);
					if (capabilities[0] === "setCachedValue") {
						expect(settlements).toBe(before);
					} else {
						expect(settlements).toBeGreaterThan(before);
					}
				}
			}),
		testTimeout,
	);

	test.effect(
		"reassembles journal entries larger than host frames",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileTestScript(
					defineNativeScript(
						'(input, host) => host.getCachedValue("large").pipe(Effect.map((value) => { if (typeof value !== "string") throw new Error("Expected recorded string"); return { length: value.length, first: value.slice(0, 5), last: value.slice(-5) }; }))',
						{ kind: "operation" },
					),
				);
				const value = '日\\"本語'.repeat(900_000);
				expect(new TextEncoder().encode(yield* encodeJson(value)).byteLength).toBeGreaterThan(
					10 * 1024 * 1024,
				);
				const { response, controls } = yield* runNative(
					compiled,
					{},
					{
						workflowExecutionId: "large-journal",
						replayJournal: yield* memoryPinnedJournal([
							{ request: cachedRequest(0, "large"), value: { value, state: "success" } },
						]),
					},
				);
				expect(response).toMatchObject({
					success: true,
					value: {
						journalLength: 1,
						state: "completed",
						output: {
							output: { length: value.length, last: value.slice(-5), first: value.slice(0, 5) },
						},
					},
				});
				expect(controls.length).toBeGreaterThan(10);
				expect(controls.every((name) => name === "journalRead")).toBe(true);
			}),
		testTimeout,
	);

	test.effect(
		"transports selected host results and boundary reasons",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileTestScript(
					defineNativeScript(
						'(input, host) => host.getCachedValue("key").pipe(Effect.catch((error) => Effect.succeed({ message: error.message, data: error.data })))',
					),
				);
				const args: unknown[][] = [];
				const success = yield* runNative(
					compiled,
					{},
					{
						functions: {
							getCachedValue: (values) =>
								Effect.sync(() => {
									args.push([...values]);
									return hostSuccess({ answer: 42 });
								}),
						},
					},
				);
				expect(success.response).toMatchObject({
					success: true,
					value: { output: { answer: 42 } },
				});
				expect(args).toEqual([["key"]]);
				const failed = yield* runNative(
					compiled,
					{},
					{
						functions: {
							getCachedValue: () =>
								Effect.succeed(
									hostFailure("Missing config", {
										keys: ["apiToken"],
										code: "missing-required-config",
									}),
								),
						},
					},
				);
				expect(failed.response).toMatchObject({
					success: true,
					value: {
						output: {
							message: "Missing config",
							data: { keys: ["apiToken"], code: "missing-required-config" },
						},
					},
				});
			}),
		testTimeout,
	);

	test.effect(
		"charges failed attempts against the total and HTTP budgets",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileTestScript(
					defineNativeScript(
						`(input, host) => Effect.gen(function* () {
  let last: unknown = null;
  const limit = input.mode === "http" ? ${SANDBOX_LIMITS.hostCalls.http} : ${SANDBOX_LIMITS.hostCalls.total};
  for (let i = 0; i <= limit; i++) {
    last = yield* (input.mode === "http" ? host.httpCall("GET", "https://example.com/budget") : host.getCachedValue("budget")).pipe(
      Effect.catch(error => Effect.succeed({ message: error.message, data: error.data ?? null }))
    );
  }
  return last;
})`,
						{ input: "Schema.Struct({ mode: Schema.String })" },
					),
				);
				for (const mode of ["total", "http"]) {
					const calls: string[] = [];
					const { response } = yield* runNative(
						compiled,
						{ mode },
						{
							functions: {
								httpCall: () =>
									Effect.sync(() => {
										calls.push("httpCall");
										return hostFailure("expected HTTP failure");
									}),
								getCachedValue: () =>
									Effect.sync(() => {
										calls.push("getCachedValue");
										return hostFailure("expected attempt failure");
									}),
							},
						},
					);
					expect(response).toMatchObject({
						success: true,
						value: {
							output: {
								data: {
									code: "execution-limit",
									operation: mode === "http" ? "httpCall" : "getCachedValue",
								},
							},
						},
					});
					expect(calls).toHaveLength(
						mode === "http" ? SANDBOX_LIMITS.hostCalls.http : SANDBOX_LIMITS.hostCalls.total,
					);
				}
			}),
		testTimeout,
	);
});
