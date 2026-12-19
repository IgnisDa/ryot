import { expect } from "bun:test";

import { DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import { validationFailed } from "@ryot-io/contract/errors";
import {
	AssistantError,
	type AssistantMessagePart,
	type AssistantProviderApi,
	type AssistantTurnFailure,
} from "@ryot-io/contract/modules/assistant/schemas";
import type { PluginActivationReview } from "@ryot-io/contract/modules/plugins/schemas";
import { agentTools } from "@ryot-io/contract/schema/agent-tool";
import {
	AssistantConversationId,
	AssistantTurnId,
	PluginCaptureId,
	PluginId,
	PluginPackageId,
	PluginRevisionId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { CapabilityId } from "@ryot-io/contract/schema/capability";
import { entitlementRequired } from "@ryot-io/contract/schema/entitlement";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { AgentToolResult } from "@ryot-io/contract/schema/tool-result";
import { fixtureManifest } from "@ryot-io/contract/testing";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { layer } from "@voila.dev/effect-bun-test";
import { and, asc, eq } from "drizzle-orm";
import { Effect, Exit, Layer, Option, Schedule, Schema, Stream } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import {
	deleteUserData,
	userLifecycleLayer,
} from "#modules/accounts/lifecycle/lifecycle.test-support";
import type { AgentToolOutcome } from "#modules/agent-tools/service";
import { idempotencyIdentity, IdempotencyKeys } from "#modules/mutations/idempotency";
import { DatabaseSession } from "#platform/db/session";
import { entitlementsLayer, provideEntitlements } from "#platform/entitlements.test-support";
import { kernelMessageRegistryLayer } from "#platform/messages.test-support";
import { truncateJsonResult } from "#platform/tool-result";
import { assistantTurn, assistantUsage } from "#schema/tables/assistant";
import { user } from "#schema/tables/auth";
import { isolatedDatabaseLayer } from "#testing/isolated-database";
import { runningPostgresWorkflowEngine } from "#testing/workflow-engine";

import { AssistantRecoveryLive } from "./layer";
import {
	AssistantModel,
	AssistantModelError,
	type AssistantModelEvent,
	type AssistantModelRequest,
	promptBinding,
} from "./provider-model";
import { AssistantProviderRepository } from "./provider-repository";
import { AssistantRepository } from "./repository";
import { AssistantService, makeAssistantService } from "./service";
import { AssistantTurnRuntime, makeAssistantTurnRuntime } from "./turn-runtime";
import { assistantCallKey, AssistantTurnWorkflow } from "./workflow";
import { AssistantWorkflowLive } from "./workflow-live";

const owner = UserId.make("assistant-loop-owner");
const other = UserId.make("assistant-loop-other");
const writeCapability = {
	input: { type: "object" },
	title: "Delete saved view",
	output: { type: "object" },
	description: "Delete a saved view",
	source: { kind: "kernel" as const },
	id: CapabilityId.make("kernel:saved-views.delete"),
	hints: { readOnly: false, idempotent: false, destructive: true },
};
const preview = {
	draftRevision: 1,
	pluginId: PluginId.make("plugin"),
	revisionId: PluginRevisionId.make("revision"),
};
const capture = (captureId: string) => ({
	draftRevision: 1,
	layout: "phone" as const,
	kind: "preview-capture" as const,
	pluginId: PluginId.make("plugin"),
	captureId: PluginCaptureId.make(captureId),
});
const noCaptures = { ownedCapture: () => Effect.succeed(null) };
const activationReview: PluginActivationReview = {
	impact: [],
	catalogs: {},
	baseCatalogs: {},
	changes: [{ kind: "site", origin: "https://api.example.test" }],
	metadata: fixtureManifest(PluginPackageId.make("owner/notes")).metadata,
};
const account = () =>
	Effect.succeed({
		authorization: { writeAccess: "confirm" as const, accessClass: "standard" as const },
	});
const database = Layer.effectDiscard(
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		yield* session.run((db) =>
			db.insert(user).values([
				{
					id: owner,
					name: "Owner",
					bootstrapCompletedAt: new Date(),
					email: "assistant-loop-owner@example.test",
				},
				{
					id: other,
					name: "Other",
					bootstrapCompletedAt: new Date(),
					email: "assistant-loop-other@example.test",
				},
			]),
		);
	}),
).pipe(Layer.provideMerge(isolatedDatabaseLayer("assistant_loop")));
const services = Layer.mergeAll(
	AssistantRepository.layer,
	IdempotencyKeys.layer,
	AssistantProviderRepository.layer,
	userLifecycleLayer,
	entitlementsLayer(["pro"]),
	kernelMessageRegistryLayer,
).pipe(Layer.provideMerge(database));
const until = <E, R>(condition: Effect.Effect<boolean, E, R>) =>
	condition.pipe(
		Effect.flatMap((ready) => (ready ? Effect.void : Effect.fail("pending" as const))),
		Effect.retry(Schedule.spaced("10 millis")),
		Effect.timeout("10 seconds"),
		Effect.orDie,
	);
const withEngine =
	<ROut, RIn>(engine: Layer.Layer<ROut, never, RIn>) =>
	<A, E, R>(effect: Effect.Effect<A, E, R>) =>
		Effect.scoped(
			Effect.flatMap(Layer.build(engine), (context) => Effect.provideContext(effect, context)),
		);
const engineFor = (runtime: AssistantTurnRuntime["Service"]) =>
	AssistantWorkflowLive.pipe(
		Layer.provide(Layer.succeed(AssistantTurnRuntime, runtime)),
		Layer.provideMerge(runningPostgresWorkflowEngine),
		Layer.fresh,
	);
const guidance = "## Find and change data\n\nWork from the person's real data.";
let admissions = 0;
const admit = Effect.fn(function* () {
	const repository = yield* AssistantRepository;
	const session = yield* DatabaseSession;
	const turn = yield* session.transaction(
		repository.submit(owner, {
			text: "Create a page",
			consentId: "test-consent",
			requestId: `request-${admissions++}`,
		}),
	);
	return { userId: owner, turnId: turn.id };
});
const makeTestService = () =>
	makeAssistantService(() => Effect.succeed("test-consent"), account, noCaptures);
const summaryMarker = "Condense the conversation above";
const usage = (inputTokens?: number) => ({
	outputTokens: {},
	inputTokens: inputTokens === undefined ? {} : { cacheRead: 0, total: inputTokens },
});
const anthropicEvent = (type: string, data: Readonly<Record<string, unknown>>) =>
	`event: ${type}\ndata: ${stableStringify({ type, ...data })}\n\n`;
const anthropicBlock = (index: number, start: unknown, delta: unknown) =>
	anthropicEvent("content_block_start", { index, content_block: start }) +
	anthropicEvent("content_block_delta", { index, delta }) +
	anthropicEvent("content_block_stop", { index });
const summarizing = (body: Readonly<Record<string, unknown>>) =>
	stableStringify(body["messages"]).includes(summaryMarker);
const activateCall = (index: number): AssistantModelEvent => ({
	arguments: {},
	type: "tool-call",
	modelCallId: `model-${index}`,
	name: agentTools.plugin_activate.name,
});
const signedThinking = (id: string): readonly AssistantModelEvent[] => [
	{ id, text: `Thinking ${id}.`, type: "reasoning-delta" },
	{
		id,
		text: "",
		type: "reasoning-delta",
		replay: { format: "anthropic", signature: `signed-${id}` },
	},
];
const partOrder = (parts: readonly AssistantMessagePart[]) =>
	parts.map((part) =>
		part.kind === "reasoning" || part.kind === "text" ? `${part.kind}:${part.text}` : part.kind,
	);
const harness = Effect.fn(function* (
	options: {
		readonly readOnly?: boolean;
		readonly failBuild?: boolean;
		readonly reasoning?: boolean;
		readonly callRounds?: number;
		readonly capturing?: boolean;
		readonly noProvider?: boolean;
		readonly gatedWrite?: boolean;
		readonly resultBytes?: number;
		readonly activation?: boolean;
		readonly imageInput?: boolean;
		readonly inputTokens?: number;
		readonly contextWindow?: number;
		readonly overflowRound?: number;
		readonly cutFirstReply?: boolean;
		readonly api?: AssistantProviderApi;
		readonly readStoredResult?: boolean;
		readonly invalidArguments?: boolean;
		readonly interruptAfterWrite?: boolean;
		readonly failProvider?: AssistantModelError["code"];
		readonly stream?: AssistantModel["Service"]["stream"];
		readonly captures?: Readonly<Record<string, Uint8Array<ArrayBuffer>>>;
		readonly localCalls?: ReadonlyArray<{ readonly name: string; readonly arguments: JsonValue }>;
	} = {},
) {
	const session = yield* DatabaseSession;
	const keys = yield* IdempotencyKeys;
	const writes: string[] = [];
	const invocations: string[] = [];
	const approvedActivations: unknown[] = [];
	let generated = 0;
	let summaries = 0;
	let firstCallId: null | string = null;
	let overflowed = false;
	const requests: AssistantModelRequest[] = [];
	const repository = yield* AssistantRepository;
	let steer: null | { readonly text: string; readonly conversationId: string } = null;
	let changed = false;
	let interrupted = false;
	let retired = false;
	let tool = agentTools.plugin_activate;
	if (options.gatedWrite) {
		tool = agentTools.execute;
	}
	if (options.capturing) {
		tool = agentTools.plugin_capture;
	}
	const requiresApproval = !options.readOnly && !options.gatedWrite;
	const runtime = yield* makeAssistantTurnRuntime({
		guidance,
		checkAccount: () =>
			retired
				? Effect.fail(new AuthUnauthorized({ reason: { code: "authentication-required" } }))
				: Effect.void,
		captures: {
			ownedCapture: (_userId, captureId) => {
				const contents = options.captures?.[captureId];
				return Effect.succeed(
					contents === undefined
						? null
						: { contents, draftRevision: 1, pluginId: "plugin", layout: "phone" as const },
				);
			},
		},
		providers: {
			authorized: () =>
				Effect.succeed(
					options.noProvider
						? null
						: {
								model: "test",
								apiKey: undefined,
								source: "instance",
								maxOutputTokens: 8_000,
								check: Effect.undefined,
								baseUrl: "https://provider.test/v1",
								api: options.api ?? "openai-compatible",
								imageInput: options.imageInput ?? false,
								contextWindow: options.contextWindow ?? 496_000,
							},
				),
		},
		tools: {
			listTrusted: () => Effect.succeed([tool]),
			prepareTrusted: () => Effect.die("unused"),
			validateTrusted: () =>
				options.invalidArguments
					? Effect.fail(validationFailed([{ path: ["query"], issue: "invalid-type" }]))
					: Effect.succeed({
							tool,
							requiresApproval: changed ? !requiresApproval : requiresApproval,
							...(options.activation ? { review: activationReview } : {}),
						}),
			callTrusted: (userId, input) =>
				Effect.gen(function* () {
					invocations.push(input.idempotencyKey);
					approvedActivations.push(input.approvedActivation);
					firstCallId ??= input.idempotencyKey.replace(/^assistant:[^:]+:/, "");
					if (options.resultBytes !== undefined) {
						return {
							result: truncateJsonResult(
								Array.from({ length: options.resultBytes / 10 }, (_, line) => `line ${line}`).join(
									"\n",
								),
								input.byteBudget,
							),
						} satisfies AgentToolOutcome;
					}
					if (options.failBuild) {
						return {
							result: truncateJsonResult({ code: "TS2304", error: "build-failed" }),
						} satisfies AgentToolOutcome;
					}
					if (options.capturing) {
						return {
							part: capture("tool"),
							result: truncateJsonResult({ layout: "phone" }),
						} satisfies AgentToolOutcome;
					}
					const result = yield* session
						.transaction(
							keys.once(
								idempotencyIdentity({
									userId,
									kind: "test:write",
									request: input.arguments,
									key: input.idempotencyKey,
								}),
								AgentToolResult,
								Effect.sync(() => {
									writes.push(input.idempotencyKey);
									return { value: preview, truncated: false } as const;
								}),
							),
						)
						.pipe(Effect.catchTag("IdempotencyConflict", Effect.die));
					if (options.interruptAfterWrite && !interrupted) {
						interrupted = true;
						return yield* Effect.interrupt;
					}
					return {
						result,
						part: { ...preview, kind: "plugin-preview" },
					} satisfies AgentToolOutcome;
				}),
		},
		model: {
			stream: (request) => {
				if (options.stream !== undefined) {
					return options.stream(request);
				}
				if (stableStringify(request.prompt.content.at(-1)).includes(summaryMarker)) {
					summaries += 1;
					return Stream.fromIterable<AssistantModelEvent>([
						{ type: "text-delta", text: `Summary ${summaries}` },
						{ type: "finish", reason: "stop", usage: usage(900) },
					]);
				}
				requests.push(request);
				generated += 1;
				if (steer !== null) {
					const { text, conversationId } = steer;
					steer = null;
					return Stream.fromEffect(
						session
							.transaction(
								repository.submit(owner, {
									text,
									conversationId,
									consentId: "test-consent",
									requestId: `steer-${generated}`,
								}),
							)
							.pipe(Effect.orDie),
					).pipe(
						Stream.flatMap(() =>
							Stream.fromIterable<AssistantModelEvent>([
								{ type: "text-delta", text: "Working on it." },
								{ type: "finish", reason: "stop", usage: usage() },
							]),
						),
					);
				}
				if (options.failProvider) {
					return Stream.fail(new AssistantModelError({ code: options.failProvider }));
				}
				if (generated === options.overflowRound && !overflowed) {
					overflowed = true;
					generated -= 1;
					return Stream.fail(new AssistantModelError({ code: "context-overflow" }));
				}
				const events: AssistantModelEvent[] = [];
				if (options.reasoning) {
					events.push(
						{ text: "Need ", id: "thinking", type: "reasoning-delta" },
						{ id: "thinking", text: "a page.", type: "reasoning-delta" },
						{
							text: "",
							id: "thinking",
							type: "reasoning-delta",
							replay: { format: "anthropic", signature: "signed" },
						},
					);
				}
				events.push({ type: "text-delta", text: "x".repeat(600) });
				if (options.cutFirstReply && generated === 1) {
					events.push({ type: "finish", usage: usage(), reason: "length" });
					return Stream.fromIterable(events);
				}
				if (options.readStoredResult && generated === 2 && firstCallId !== null) {
					events.push({
						type: "tool-call",
						name: "read_result",
						modelCallId: "model-read",
						arguments: { limit: 2, offset: 2_000, outputId: firstCallId },
					});
				} else if (options.localCalls && generated === 1) {
					for (const [index, call] of options.localCalls.entries()) {
						events.push({ ...call, type: "tool-call", modelCallId: `model-local-${index}` });
					}
				} else if (!options.localCalls && generated <= (options.callRounds ?? 1)) {
					events.push({
						arguments: {},
						name: tool.name,
						type: "tool-call",
						modelCallId: `model-${generated}`,
					});
				}
				events.push({ type: "finish", reason: "stop", usage: usage(options.inputTokens) });
				return Stream.fromIterable(events);
			},
		},
	});
	return {
		writes,
		runtime,
		requests,
		invocations,
		approvedActivations,
		summaries: () => summaries,
		generated: () => generated,
		retire: () => {
			retired = true;
		},
		changeDescriptor: () => {
			changed = true;
		},
		steerNext: (conversationId: string, text: string) => {
			steer = { text, conversationId };
		},
	};
});

layer(services, { excludeTestServices: true })((test) => {
	test.effect(
		"restarts awaiting approval, refuses stale/competing decisions, and dispatches once",
		() =>
			Effect.gen(function* () {
				const repository = yield* AssistantRepository;
				const setup = yield* harness();
				const payload = yield* admit();
				const engine = engineFor(setup.runtime);
				const executionId = yield* AssistantTurnWorkflow.executionId(payload);
				yield* Effect.gen(function* () {
					const service = yield* makeTestService();
					yield* service.recover();
					yield* until(
						repository
							.loadTurn(owner, payload.turnId)
							.pipe(Effect.map((state) => state?.turn.status === "awaiting-approval")),
					);

					yield* until(
						AssistantTurnWorkflow.poll(executionId).pipe(
							Effect.map((result) => Option.isSome(result) && result.value._tag === "Suspended"),
						),
					);
				}).pipe(withEngine(engine));
				expect(setup.writes).toEqual([]);
				const state = yield* repository.loadTurn(owner, payload.turnId);
				assert(state);
				const call = state.calls[0];
				assert(call);
				const decision = {
					toolCallId: call.call.id,
					decision: "approve" as const,
					expectedRevision: call.revision,
					turnId: AssistantTurnId.make(payload.turnId),
					conversationId: AssistantConversationId.make(state.turn.conversationId),
				};
				yield* Effect.gen(function* () {
					const service = yield* makeTestService();
					yield* service.decide(owner, decision);
					yield* service.decide(owner, decision);
					assertExitFails(
						yield* Effect.exit(service.decide(owner, { ...decision, decision: "decline" })),
						new AssistantError({ reason: { code: "decision-conflict" } }),
					);
					yield* until(
						repository
							.loadTurn(owner, payload.turnId)
							.pipe(Effect.map((current) => current?.turn.status === "completed")),
					);
				}).pipe(withEngine(engineFor(setup.runtime)));
				expect(setup.generated()).toBe(2);
				expect(setup.writes).toHaveLength(1);
				const finished = yield* repository.loadTurn(owner, payload.turnId);
				assert(finished);
				expect(
					finished.messages
						.flatMap((message) => message.parts)
						.filter((part) => part.kind === "plugin-preview"),
				).toEqual([{ kind: "plugin-preview", ...preview }]);
			}),
	);

	test.effect(
		"records the review an activation needs approved and passes the approved review to its call",
		() =>
			Effect.gen(function* () {
				const repository = yield* AssistantRepository;
				const setup = yield* harness({ activation: true });
				const payload = yield* admit();
				yield* Effect.gen(function* () {
					const service = yield* makeTestService();
					yield* service.recover();
					yield* until(
						repository
							.loadTurn(owner, payload.turnId)
							.pipe(Effect.map((state) => state?.turn.status === "awaiting-approval")),
					);
				}).pipe(withEngine(engineFor(setup.runtime)));
				const state = yield* repository.loadTurn(owner, payload.turnId);
				assert(state);
				const call = state.calls[0];
				assert(call?.call.kind === "tool");
				expect(call.call).toMatchObject({
					requiresApproval: true,
					tool: "plugin_activate",
					review: activationReview,
				});
				expect(setup.approvedActivations).toEqual([]);
				yield* Effect.gen(function* () {
					const service = yield* makeTestService();
					yield* service.decide(owner, {
						decision: "approve",
						toolCallId: call.call.id,
						expectedRevision: call.revision,
						turnId: AssistantTurnId.make(payload.turnId),
						conversationId: AssistantConversationId.make(state.turn.conversationId),
					});
					yield* until(
						repository
							.loadTurn(owner, payload.turnId)
							.pipe(Effect.map((current) => current?.turn.status === "completed")),
					);
				}).pipe(withEngine(engineFor(setup.runtime)));
				expect(setup.approvedActivations).toEqual([activationReview]);
			}),
	);

	test.effect("stop wakes a turn awaiting approval and settles it without dispatching", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const setup = yield* harness();
			const payload = yield* admit();
			const executionId = yield* AssistantTurnWorkflow.executionId(payload);
			yield* Effect.gen(function* () {
				const service = yield* makeTestService();
				yield* service.recover();
				yield* until(
					AssistantTurnWorkflow.poll(executionId).pipe(
						Effect.map((result) => Option.isSome(result) && result.value._tag === "Suspended"),
					),
				);
				const state = yield* repository.loadTurn(owner, payload.turnId);
				assert(state);
				const stop = {
					turnId: AssistantTurnId.make(payload.turnId),
					conversationId: AssistantConversationId.make(state.turn.conversationId),
				};
				yield* service.interrupt(owner, stop);
				yield* until(
					AssistantTurnWorkflow.poll(executionId).pipe(
						Effect.map((result) => Option.isSome(result) && result.value._tag === "Complete"),
					),
				);
				expect(yield* Effect.flip(service.interrupt(owner, stop))).toEqual(
					new AssistantError({ reason: { code: "turn-not-active" } }),
				);
			}).pipe(withEngine(engineFor(setup.runtime)));
			const final = yield* repository.loadTurn(owner, payload.turnId);
			assert(final);
			expect(final.turn.status).toBe("interrupted");
			expect(final.calls.map((call) => call.result)).toEqual([
				{ truncated: false, value: { interrupted: true } },
			]);
			expect(setup.writes).toEqual([]);
			expect(setup.generated()).toBe(1);
		}),
	);

	test.effect("waits for answers to a question, keeps the plan and stops while waiting", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const localCalls = [
				{
					name: "todo",
					arguments: { items: [{ status: "in_progress", content: "Pick a layout" }] },
				},
				{
					name: "question",
					arguments: { questions: [{ question: "Which layout?", options: ["Grid", "List"] }] },
				},
			];
			for (const stop of [false, true]) {
				const setup = yield* harness({ localCalls });
				const payload = yield* admit();
				const executionId = yield* AssistantTurnWorkflow.executionId(payload);
				yield* Effect.gen(function* () {
					const service = yield* makeTestService();
					yield* service.recover();
					yield* until(
						AssistantTurnWorkflow.poll(executionId).pipe(
							Effect.map((result) => Option.isSome(result) && result.value._tag === "Suspended"),
						),
					);
					const state = yield* repository.loadTurn(owner, payload.turnId);
					assert(state);
					expect(state.turn.status).toBe("awaiting-input");
					const question = state.calls.find(
						({ call }) => call.kind === "tool" && call.tool === "question",
					);
					assert(question);
					const target = {
						toolCallId: question.call.id,
						turnId: AssistantTurnId.make(payload.turnId),
						conversationId: AssistantConversationId.make(state.turn.conversationId),
					};
					if (stop) {
						yield* service.interrupt(owner, target);
					} else {
						assertExitFails(
							yield* Effect.exit(service.answer(owner, { ...target, answers: ["Grid", "Extra"] })),
							new AssistantError({ reason: { code: "answer-invalid" } }),
						);
						yield* service.answer(owner, { ...target, answers: ["Grid"] });
						yield* service.answer(owner, { ...target, answers: ["Grid"] });
						assertExitFails(
							yield* Effect.exit(service.answer(owner, { ...target, answers: ["List"] })),
							new AssistantError({ reason: { code: "decision-conflict" } }),
						);
					}
					yield* until(
						AssistantTurnWorkflow.poll(executionId).pipe(
							Effect.map((result) => Option.isSome(result) && result.value._tag === "Complete"),
						),
					);
				}).pipe(withEngine(engineFor(setup.runtime)));
				const final = yield* repository.loadTurn(owner, payload.turnId);
				assert(final);
				expect(final.turn.status).toBe(stop ? "interrupted" : "completed");
				expect(final.calls.map(({ result }) => result)).toEqual([
					{ truncated: false, value: { updated: true } },
					{
						truncated: false,
						value: stop
							? { interrupted: true }
							: { answers: [{ answer: "Grid", question: "Which layout?" }] },
					},
				]);
				expect(setup.generated()).toBe(stop ? 1 : 2);
			}
		}),
	);

	test.effect("fails the turn when its workflow crashes", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const setup = yield* harness({ callRounds: 0, readOnly: true });
			const payload = yield* admit();
			yield* AssistantTurnWorkflow.execute(payload).pipe(
				withEngine(engineFor({ ...setup.runtime, recordRound: () => Effect.die("broken") })),
			);
			const state = yield* repository.loadTurn(owner, payload.turnId);
			expect(state?.turn).toMatchObject({
				status: "failed",
				failure: { code: "execution-failed" },
			});
		}),
	);

	test.effect("delivers a message sent mid-turn at the next step before completing", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const setup = yield* harness({ callRounds: 0, readOnly: true });
			const payload = yield* admit();
			const conversationId = (yield* repository.loadTurn(owner, payload.turnId))?.turn
				.conversationId;
			assert(conversationId);
			setup.steerNext(conversationId, "Use a dark theme");
			yield* AssistantTurnWorkflow.execute(payload).pipe(withEngine(engineFor(setup.runtime)));
			const state = yield* repository.loadTurn(owner, payload.turnId);
			assert(state);
			expect(state.turn.status).toBe("completed");
			expect(setup.generated()).toBe(2);
			expect(
				state.messages.flatMap(({ role, parts }) =>
					parts.length === 0 ? [] : [[role, parts.map((part) => part.kind)]],
				),
			).toEqual([
				["user", ["text"]],
				["assistant", ["text"]],
				["user", ["text"]],
				["assistant", ["text"]],
			]);
			expect(stableStringify(setup.requests[1]?.prompt)).toContain("Use a dark theme");
			expect(stableStringify(setup.requests[0]?.prompt)).not.toContain("Use a dark theme");
		}),
	);

	test.effect(
		"replays a queued message and turns undelivered ones into the next turn on stop",
		() =>
			Effect.gen(function* () {
				const repository = yield* AssistantRepository;
				const setup = yield* harness({ callRounds: 1 });
				const payload = yield* admit();
				const executionId = yield* AssistantTurnWorkflow.executionId(payload);
				yield* Effect.gen(function* () {
					const service = yield* makeTestService();
					yield* service.recover();
					yield* until(
						AssistantTurnWorkflow.poll(executionId).pipe(
							Effect.map((result) => Option.isSome(result) && result.value._tag === "Suspended"),
						),
					);
					const state = yield* repository.loadTurn(owner, payload.turnId);
					assert(state);
					const conversationId = AssistantConversationId.make(state.turn.conversationId);
					const queued = { conversationId, requestId: "queued", text: "Then add a chart" };
					const sent = yield* service.submit(owner, queued);
					expect(String(sent.turnId)).toBe(payload.turnId);
					expect(yield* service.submit(owner, queued)).toEqual(sent);
					expect(yield* Effect.flip(service.submit(owner, { ...queued, text: "Other" }))).toEqual(
						new AssistantError({ reason: { code: "request-conflict" } }),
					);
					yield* service.interrupt(owner, { conversationId, turnId: sent.turnId });
					yield* until(
						repository
							.loadTurn(owner, payload.turnId)
							.pipe(Effect.map((current) => current?.turn.status === "interrupted")),
					);
					yield* until(
						repository.recoverableTurns.pipe(
							Effect.map((active) =>
								active.every((turn) => turn.conversationId !== conversationId),
							),
						),
					);
					const conversation = yield* (yield* DatabaseSession).run((db) =>
						db
							.select({ text: assistantTurn.text, status: assistantTurn.status })
							.from(assistantTurn)
							.where(eq(assistantTurn.conversationId, conversationId))
							.orderBy(asc(assistantTurn.createdAt)),
					);
					expect(conversation.map(({ text, status }) => [text, status])).toEqual([
						["Create a page", "interrupted"],
						["Then add a chart", "completed"],
					]);
				}).pipe(withEngine(engineFor(setup.runtime)));
				expect(setup.generated()).toBe(2);
			}),
	);

	test.effect(
		"records an execute write for approval, answers with the decision and stores its outcome",
		() =>
			Effect.gen(function* () {
				const repository = yield* AssistantRepository;
				const session = yield* DatabaseSession;
				for (const decision of ["approve", "decline"] as const) {
					const setup = yield* harness({ gatedWrite: true });
					const payload = yield* admit();
					yield* setup.runtime.recordRound(payload, 1, yield* setup.runtime.generate(payload, 1));
					const parent = (yield* repository.loadTurn(owner, payload.turnId))?.calls[0];
					assert(parent?.call.kind === "tool");
					const writer = { userId: owner, callId: parent.id, turnId: payload.turnId };
					const write = { index: 0, capability: writeCapability, input: { savedViewId: "view" } };
					expect(yield* setup.runtime.requestWrite(writer, write)).toBeNull();
					expect(yield* setup.runtime.requestWrite(writer, write)).toBeNull();
					const waiting = yield* repository.loadTurn(owner, payload.turnId);
					assert(waiting);
					expect(waiting.turn.status).toBe("awaiting-approval");
					const child = waiting.calls[1];
					assert(child?.call.kind === "capability");
					expect(child.call.parentId).toBe(parent.call.id);
					expect(child.call.capability).toEqual(writeCapability);
					yield* session.transaction(
						repository.decide(owner, {
							decision,
							toolCallId: child.id,
							turnId: payload.turnId,
							expectedRevision: child.revision,
							conversationId: waiting.turn.conversationId,
						}),
					);
					expect(yield* setup.runtime.requestWrite(writer, write)).toBe(decision);
					const outcome = decision === "approve" ? { deleted: true } : { declined: true };
					yield* setup.runtime.settleWrite(writer, 0, outcome);
					yield* setup.runtime.settleWrite(writer, 0, { ignored: true });
					const settled = yield* repository.loadTurn(owner, payload.turnId);
					expect(settled?.calls[1]?.result).toEqual({ value: outcome, truncated: false });
				}
			}),
	);

	test.effect("declines an expired write for its user and keeps a decision the user made", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const session = yield* DatabaseSession;
			const setup = yield* harness({ gatedWrite: true });
			const payload = yield* admit();
			yield* setup.runtime.recordRound(payload, 1, yield* setup.runtime.generate(payload, 1));
			const parent = (yield* repository.loadTurn(owner, payload.turnId))?.calls[0];
			assert(parent?.call.kind === "tool");
			const writer = { userId: owner, callId: parent.id, turnId: payload.turnId };
			const write = { capability: writeCapability, input: { savedViewId: "view" } };
			expect(yield* setup.runtime.requestWrite(writer, { ...write, index: 0 })).toBeNull();
			expect(yield* setup.runtime.expireWrite(writer, 0)).toBe("decline");
			expect(yield* setup.runtime.expireWrite(writer, 0)).toBe("decline");
			yield* setup.runtime.settleWrite(writer, 0, { declined: true });
			const expired = yield* repository.loadTurn(owner, payload.turnId);
			assert(expired);
			expect(expired.calls[1]).toMatchObject({
				decision: "decline",
				result: { truncated: false, value: { declined: true } },
			});
			expect(expired.turn.status).toBe("running");

			expect(yield* setup.runtime.requestWrite(writer, { ...write, index: 1 })).toBeNull();
			const waiting = yield* repository.loadTurn(owner, payload.turnId);
			const child = waiting?.calls[2];
			assert(waiting && child?.call.kind === "capability");
			yield* session.transaction(
				repository.decide(owner, {
					decision: "approve",
					toolCallId: child.id,
					turnId: payload.turnId,
					expectedRevision: child.revision,
					conversationId: waiting.turn.conversationId,
				}),
			);
			expect(yield* setup.runtime.expireWrite(writer, 1)).toBe("approve");
		}),
	);

	test.effect(
		"decline never dispatches and a changed approval requirement cannot use a prior approval",
		() =>
			Effect.gen(function* () {
				const repository = yield* AssistantRepository;
				const session = yield* DatabaseSession;
				for (const decision of ["decline", "approve"] as const) {
					const setup = yield* harness();
					const payload = yield* admit();
					const round = yield* setup.runtime.generate(payload, 1);
					yield* setup.runtime.recordRound(payload, 1, round);
					const state = yield* repository.loadTurn(owner, payload.turnId);
					assert(state);
					const call = state.calls[0];
					assert(call);
					yield* session.transaction(
						repository.decide(owner, {
							decision,
							toolCallId: call.id,
							turnId: payload.turnId,
							expectedRevision: call.revision,
							conversationId: state.turn.conversationId,
						}),
					);
					setup.changeDescriptor();
					yield* setup.runtime.dispatch(payload, call.id);
					expect(setup.invocations).toEqual([]);
					const result = yield* repository.loadTurn(owner, payload.turnId);
					assert(result);
					expect(result.calls[0]?.result).toEqual(
						decision === "decline"
							? { truncated: false, value: { declined: true } }
							: {
									truncated: false,
									value: {
										error: "tool-failed",
										message: "The tool's approval requirement changed",
									},
								},
					);
				}
			}),
	);

	test.effect(
		"dispatches a call that now needs an approval it wasn't asked for without approving it",
		() =>
			Effect.gen(function* () {
				const repository = yield* AssistantRepository;
				const setup = yield* harness({ readOnly: true });
				const payload = yield* admit();
				const round = yield* setup.runtime.generate(payload, 1);
				yield* setup.runtime.recordRound(payload, 1, round);
				const state = yield* repository.loadTurn(owner, payload.turnId);
				assert(state);
				const call = state.calls[0];
				assert(call?.call.kind === "tool" && !call.call.requiresApproval);
				setup.changeDescriptor();
				yield* setup.runtime.dispatch(payload, call.id);
				expect(setup.invocations).toHaveLength(1);
				expect(setup.approvedActivations).toEqual([undefined]);
			}),
	);

	test.effect("replays after an owner write commits without duplicating writes or text", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const setup = yield* harness({ readOnly: true, interruptAfterWrite: true });
			const payload = yield* admit();
			const result = yield* setup.runtime.generate(payload, 1);
			yield* setup.runtime.generate(payload, 1);
			const state = yield* repository.loadTurn(owner, payload.turnId);
			assert(state);
			expect(
				state.messages.filter((message) => message.id === `${payload.turnId}:round:1:text`),
			).toHaveLength(1);
			yield* setup.runtime.recordRound(payload, 1, result);
			const call = result.calls[0];
			assert(call);
			expect(Exit.isFailure(yield* Effect.exit(setup.runtime.dispatch(payload, call.id)))).toBe(
				true,
			);
			yield* setup.runtime.dispatch(payload, call.id);
			yield* setup.runtime.dispatch(payload, call.id);
			expect(setup.writes).toHaveLength(1);
			expect(setup.invocations).toHaveLength(2);
			expect(setup.invocations[0]).toBe(setup.invocations[1]);
		}),
	);

	test.effect("runs until the model stops calling tools and records failures without prose", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const cases: readonly (readonly [
				NonNullable<Parameters<typeof harness>[0]>,
				"completed" | AssistantTurnFailure["code"],
			])[] = [
				[{ readOnly: true, callRounds: 20 }, "completed"],
				[{ failProvider: "provider-failed" }, "provider-failed"],
				[{ failProvider: "context-overflow" }, "request-limit"],
				[{ noProvider: true }, "provider-unavailable"],
			];
			for (const [options, outcome] of cases) {
				const setup = yield* harness(options);
				const payload = yield* admit();
				yield* AssistantTurnWorkflow.execute(payload).pipe(withEngine(engineFor(setup.runtime)));
				const state = yield* repository.loadTurn(owner, payload.turnId);
				assert(state);
				if (outcome === "completed") {
					expect(state.turn.status).toBe("completed");
					expect(setup.generated()).toBe(21);
				} else {
					expect(state.turn.status).toBe("failed");
					expect(state.turn.failure).toEqual({ code: outcome });
				}
			}
		}),
	);

	test.effect("prompts with Ryo's role, the shared agent guidance and Ryo's own sections", () =>
		Effect.gen(function* () {
			const setup = yield* harness({ readOnly: true });
			yield* AssistantTurnWorkflow.execute(yield* admit()).pipe(
				withEngine(engineFor(setup.runtime)),
			);
			const system = setup.requests[0]?.prompt.content[0];
			assert(system?.role === "system");
			expect(system.content.startsWith("## Role\n\nYou are Ryo")).toBe(true);
			expect(system.content).toContain(`\n\n${guidance}\n\n## Working in the chat\n\n`);
			expect(system.content).toContain("read_result");
			expect(system.content).toContain("\n\n## Replies\n\n");
		}),
	);

	test.effect("continues a reply that reached the output limit", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const setup = yield* harness({ callRounds: 0, readOnly: true, cutFirstReply: true });
			const payload = yield* admit();
			yield* AssistantTurnWorkflow.execute(payload).pipe(withEngine(engineFor(setup.runtime)));
			const state = yield* repository.loadTurn(owner, payload.turnId);
			assert(state);
			expect(state.turn.status).toBe("completed");
			expect(setup.generated()).toBe(2);
			expect(
				state.messages.flatMap((message) =>
					message.parts.flatMap((part) => (part.kind === "instruction" ? [message.role] : [])),
				),
			).toEqual(["user"]);
			expect(stableStringify(setup.requests[1]?.prompt)).toContain("reached the output limit");
		}),
	);

	test.effect("stores oversized tool output, previews it and reads it back", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const setup = yield* harness({
				readOnly: true,
				resultBytes: 120_000,
				readStoredResult: true,
			});
			const payload = yield* admit();
			yield* AssistantTurnWorkflow.execute(payload).pipe(withEngine(engineFor(setup.runtime)));
			const state = yield* repository.loadTurn(owner, payload.turnId);
			assert(state);
			expect(state.turn.status).toBe("completed");
			const [stored, read] = state.calls;
			assert(stored?.result && read?.result);
			expect(stored.result).toMatchObject({
				lines: 12_000,
				outputId: stored.id,
				truncated: "retained",
			});
			expect(read.result).toEqual({
				truncated: false,
				value: {
					endLine: 2_001,
					startLine: 2_000,
					totalLines: 12_000,
					text: "2000: line 1999\n2001: line 2000",
				},
			});
			const prompt = stableStringify(setup.requests[1]?.prompt);
			expect(prompt).toContain(`outputId: \\"${stored.id}\\"`);
			expect(prompt).not.toContain("line 6000");
		}),
	);

	test.effect("compacts older history before the context window fills, and on overflow", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const session = yield* DatabaseSession;
			for (const options of [
				{ callRounds: 6, readOnly: true, resultBytes: 30_000, contextWindow: 40_000 },
				{ callRounds: 3, readOnly: true, overflowRound: 3 },
			]) {
				const setup = yield* harness(options);
				const payload = yield* admit();
				yield* AssistantTurnWorkflow.execute(payload).pipe(withEngine(engineFor(setup.runtime)));
				const state = yield* repository.loadTurn(owner, payload.turnId);
				assert(state);
				expect(state.turn.status).toBe("completed");
				expect(setup.summaries()).toBeGreaterThan(0);
				expect(
					yield* session.run((db) =>
						db
							.select({
								inputTokens: assistantUsage.inputTokens,
								characters: assistantUsage.promptCharacters,
							})
							.from(assistantUsage)
							.where(
								and(
									eq(assistantUsage.turnId, payload.turnId),
									eq(assistantUsage.purpose, "summary"),
								),
							),
					),
				).toEqual(
					Array.from({ length: setup.summaries() }, () => ({ inputTokens: 900, characters: null })),
				);
				expect(
					state.messages.some((message) =>
						message.parts.some((part) => part.kind === "compaction"),
					),
				).toBe(true);
				expect(stableStringify(setup.requests.at(-1)?.prompt)).toContain("<conversation-summary>");
				expect(state.calls.every((call) => call.result !== null)).toBe(true);
			}
		}),
	);

	test.effect(
		"compacts through the Anthropic Messages API in the round's own request, with its tools and thinking",
		() =>
			Effect.gen(function* () {
				const repository = yield* AssistantRepository;
				const bodies: Readonly<Record<string, unknown>>[] = [];
				const client = HttpClient.make((incoming) =>
					Effect.gen(function* () {
						const body =
							incoming.body._tag === "Uint8Array"
								? yield* Schema.decodeEffect(
										Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
									)(new TextDecoder().decode(incoming.body.body))
								: {};
						bodies.push(body);
						const rounds = bodies.filter((item) => !summarizing(item)).length;
						let answer = anthropicBlock(
							1,
							{ text: "", type: "text" },
							{ text: "Done.", type: "text_delta" },
						);
						if (summarizing(body)) {
							answer = anthropicBlock(
								1,
								{ text: "", type: "text" },
								{ text: "Summary", type: "text_delta" },
							);
						} else if (rounds <= 6) {
							answer = anthropicBlock(
								1,
								{
									input: {},
									type: "tool_use",
									id: `toolu_${rounds}`,
									name: agentTools.plugin_activate.name,
								},
								{ partial_json: "{}", type: "input_json_delta" },
							);
						}
						return HttpClientResponse.fromWeb(
							incoming,
							new Response(
								anthropicEvent("message_start", {
									message: {
										content: [],
										id: "message",
										type: "message",
										model: "claude",
										role: "assistant",
										stop_reason: null,
										stop_sequence: null,
										usage: { input_tokens: 0, output_tokens: 1 },
									},
								}) +
									anthropicEvent("content_block_start", {
										index: 0,
										content_block: { thinking: "", signature: "", type: "thinking" },
									}) +
									anthropicEvent("content_block_delta", {
										index: 0,
										delta: { thinking: "Thinking.", type: "thinking_delta" },
									}) +
									anthropicEvent("content_block_delta", {
										index: 0,
										delta: { type: "signature_delta", signature: `signed-${bodies.length}` },
									}) +
									anthropicEvent("content_block_stop", { index: 0 }) +
									answer +
									anthropicEvent("message_delta", {
										usage: { output_tokens: 5 },
										delta: {
											stop_sequence: null,
											stop_reason: answer.includes("tool_use") ? "tool_use" : "end_turn",
										},
									}) +
									anthropicEvent("message_stop", {}),
								{ headers: { "content-type": "text/event-stream" } },
							),
						);
					}).pipe(Effect.orDie),
				);
				const anthropic = yield* AssistantModel.make.pipe(
					Effect.provideService(HttpClient.HttpClient, client),
				);
				const setup = yield* harness({
					readOnly: true,
					api: "anthropic",
					resultBytes: 30_000,
					contextWindow: 40_000,
					stream: anthropic.stream,
				});
				const payload = yield* admit();
				yield* AssistantTurnWorkflow.execute(payload).pipe(withEngine(engineFor(setup.runtime)));
				expect((yield* repository.loadTurn(owner, payload.turnId))?.turn.status).toBe("completed");
				const summary = bodies.find(summarizing);
				assert(summary !== undefined);
				expect(summary["system"]).toEqual(bodies[0]?.["system"]);
				expect(summary["tools"]).toEqual(bodies[0]?.["tools"]);
				expect(summary["thinking"]).toEqual({ type: "adaptive", display: "summarized" });
				expect(stableStringify(summary["messages"])).toContain('"signature":"signed-1"');
				expect(stableStringify(bodies.at(-1)?.["messages"])).toContain("<conversation-summary>");
			}),
	);

	test.effect("stores and replays a round's thinking, text and tool calls in stream order", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const requests: AssistantModelRequest[] = [];
			const setup = yield* harness({
				readOnly: true,
				api: "anthropic",
				stream: (request) => {
					requests.push(request);
					return Stream.fromIterable<AssistantModelEvent>(
						requests.length === 1
							? [
									...signedThinking("a"),
									{ text: "check X", type: "text-delta" },
									activateCall(0),
									...signedThinking("b"),
									{ text: "and Y", type: "text-delta" },
									activateCall(1),
									{ type: "finish", usage: usage(), reason: "tool-calls" },
								]
							: [
									{ text: "Done.", type: "text-delta" },
									{ type: "finish", reason: "stop", usage: usage() },
								],
					);
				},
			});
			const payload = yield* admit();
			yield* AssistantTurnWorkflow.execute(payload).pipe(withEngine(engineFor(setup.runtime)));
			const state = yield* repository.loadTurn(owner, payload.turnId);
			assert(state);
			expect(
				partOrder(state.messages.find((message) => message.role === "assistant")?.parts ?? []),
			).toEqual([
				"reasoning:Thinking a.",
				"text:check X",
				"tool-call",
				"reasoning:Thinking b.",
				"text:and Y",
				"tool-call",
			]);
			const replayed = requests[1]?.prompt.content.find((message) => message.role === "assistant");
			assert(replayed?.role === "assistant");
			expect(
				replayed.content.map((part) =>
					part.type === "text" || part.type === "reasoning"
						? `${part.type}:${part.text}`
						: part.type,
				),
			).toEqual([
				"reasoning:Thinking a.",
				"text:check X",
				"tool-call",
				"reasoning:Thinking b.",
				"text:and Y",
				"tool-call",
			]);
		}),
	);

	test.effect("streams a round's reasoning, with its replay data, before the round's text", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const setup = yield* harness({ readOnly: true, reasoning: true });
			const payload = yield* admit();
			const round = yield* setup.runtime.generate(payload, 1);
			yield* setup.runtime.recordRound(payload, 1, round);
			const state = yield* repository.loadTurn(owner, payload.turnId);
			assert(state);
			const [request] = setup.requests;
			const system = request?.prompt.content[0];
			assert(request && system?.role === "system");
			expect(
				state.messages.filter((message) => message.role === "assistant").map(({ parts }) => parts),
			).toEqual([
				[
					{
						kind: "reasoning",
						text: "Need a page.",
						replay: {
							capture: null,
							block: { format: "anthropic", signature: "signed" },
							binding: promptBinding(system.content, request.tools, request.provider),
						},
					},
					{ kind: "text", text: "x".repeat(600) },
					...round.calls.map((call) => ({ call, kind: "tool-call" as const })),
				],
			]);
		}),
	);

	test.effect("returns invalid tool arguments to the model instead of failing the turn", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const setup = yield* harness({ invalidArguments: true });
			const payload = yield* admit();
			yield* AssistantTurnWorkflow.execute(payload).pipe(withEngine(engineFor(setup.runtime)));
			const state = yield* repository.loadTurn(owner, payload.turnId);
			assert(state);
			expect(state.turn.status).toBe("completed");
			expect(setup.generated()).toBe(2);
			expect(setup.invocations).toEqual([]);
			const [call] = state.calls;
			assert(call);
			expect(call.decision).toBeNull();
			expect(call.call.requiresApproval).toBe(false);
			assert(call.result && !call.result.truncated);
			expect(call.result.value).toMatchObject({
				error: "tool-failed",
				message: 'The request isn\'t valid. [{"issue":"invalid-type","path":["query"]}]',
			});
		}),
	);

	test.effect("answers a call to an unknown tool with an error the model can correct", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const setup = yield* harness({
				localCalls: [{ arguments: { page: 1 }, name: "kernel_dummy_placeholder" }],
			});
			const payload = yield* admit();
			yield* AssistantTurnWorkflow.execute(payload).pipe(withEngine(engineFor(setup.runtime)));
			const state = yield* repository.loadTurn(owner, payload.turnId);
			assert(state);
			expect(state.turn.status).toBe("completed");
			expect(setup.generated()).toBe(2);
			expect(setup.invocations).toEqual([]);
			const [call] = state.calls;
			assert(call);
			expect(call.call).toMatchObject({
				kind: "unknown-tool",
				arguments: { page: 1 },
				modelCallId: "model-local-0",
				tool: "kernel_dummy_placeholder",
			});
			const error = {
				error: "tool-failed",
				message:
					'There is no tool named "kernel_dummy_placeholder". Use one of your available tools.',
			};
			expect(call.result).toEqual({ value: error, truncated: false });
			const prompt = setup.requests[1]?.prompt.content ?? [];
			expect(
				prompt.flatMap((message) =>
					message.role === "assistant"
						? message.content.flatMap((part) =>
								part.type === "tool-call" ? [{ id: part.id, name: part.name }] : [],
							)
						: [],
				),
			).toEqual([{ id: "model-local-0", name: "kernel_dummy_placeholder" }]);
			expect(
				prompt.flatMap((message) =>
					message.role === "tool"
						? message.content.flatMap((part) =>
								part.type === "tool-result" ? [{ id: part.id, result: part.result }] : [],
							)
						: [],
				),
			).toEqual([{ result: error, id: "model-local-0" }]);
		}),
	);

	test.effect(
		"retains bounded compiler diagnostics for repair and rechecks lifecycle before dispatch",
		() =>
			Effect.gen(function* () {
				const repository = yield* AssistantRepository;
				const setup = yield* harness({ readOnly: true, failBuild: true });
				const payload = yield* admit();
				const result = yield* setup.runtime.generate(payload, 1);
				yield* setup.runtime.recordRound(payload, 1, result);
				const call = result.calls[0];
				assert(call);
				yield* setup.runtime.dispatch(payload, call.id);
				const state = yield* repository.loadTurn(owner, payload.turnId);
				assert(state);
				expect(stableStringify(state.calls[0]?.result)).toContain("TS2304");
				setup.retire();
				assertExitFails(
					yield* Effect.exit(setup.runtime.dispatch(payload, call.id)),
					new AuthUnauthorized({ reason: { code: "authentication-required" } }),
				);
			}),
	);

	test.effect("demo approval is refused before a decision is persisted", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const setup = yield* harness();
			const payload = yield* admit();
			const result = yield* setup.runtime.generate(payload, 1);
			yield* setup.runtime.recordRound(payload, 1, result);
			const state = yield* repository.loadTurn(owner, payload.turnId);
			assert(state);
			const call = state.calls[0];
			assert(call);
			yield* Effect.gen(function* () {
				const service = yield* makeAssistantService(
					() => Effect.succeed("test-consent"),
					() => Effect.succeed({ authorization: { accessClass: "demo", writeAccess: "confirm" } }),
					noCaptures,
				);
				assertExitFails(
					yield* Effect.exit(
						service.decide(owner, {
							decision: "approve",
							toolCallId: call.call.id,
							expectedRevision: call.revision,
							turnId: AssistantTurnId.make(payload.turnId),
							conversationId: AssistantConversationId.make(state.turn.conversationId),
						}),
					),
					new DemoOperationProtected({ reason: { code: "demo-operation-protected" } }),
				);
			}).pipe(withEngine(engineFor(setup.runtime)));
			expect((yield* repository.loadTurn(owner, payload.turnId))?.calls[0]?.decision).toBeNull();
		}),
	);

	test.effect("recovers a committed approval without its wake", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const session = yield* DatabaseSession;
			const setup = yield* harness();
			const payload = yield* admit();
			const round = yield* setup.runtime.generate(payload, 1);
			yield* setup.runtime.recordRound(payload, 1, round);
			const waiting = yield* repository.loadTurn(owner, payload.turnId);
			assert(waiting);
			const call = waiting.calls[0];
			assert(call);
			yield* session.transaction(
				repository.decide(owner, {
					toolCallId: call.id,
					decision: "approve",
					turnId: payload.turnId,
					expectedRevision: call.revision,
					conversationId: waiting.turn.conversationId,
				}),
			);
			yield* Effect.gen(function* () {
				const service = yield* makeTestService();
				yield* service.recover();
				yield* until(
					repository
						.loadTurn(owner, payload.turnId)
						.pipe(Effect.map((state) => state?.turn.status === "completed")),
				);
			}).pipe(withEngine(engineFor(setup.runtime)));
			expect(
				setup.writes.filter((key) => key === assistantCallKey(payload.turnId, call.id)),
			).toHaveLength(1);
			const state = yield* repository.loadTurn(owner, payload.turnId);
			assert(state);
		}),
	);
	test.effect(
		"shows the capture plugin_capture returns through the newest capture, offering the tool only to models that take images",
		() =>
			Effect.gen(function* () {
				const repository = yield* AssistantRepository;
				const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
				const complete = (setup: Effect.Success<ReturnType<typeof harness>>) =>
					Effect.gen(function* () {
						const payload = yield* admit();
						yield* Effect.gen(function* () {
							const service = yield* makeTestService();
							yield* service.recover();
							yield* until(
								repository
									.loadTurn(owner, payload.turnId)
									.pipe(Effect.map((state) => state?.turn.status === "completed")),
							);
						}).pipe(withEngine(engineFor(setup.runtime)));
					});
				const seeing = yield* harness({
					readOnly: true,
					capturing: true,
					imageInput: true,
					captures: { tool: jpeg },
				});
				yield* complete(seeing);
				expect(seeing.requests[0]?.tools.map(({ name }) => name)).toContain("plugin_capture");
				const last = seeing.requests[1]?.prompt.content.at(-1);
				assert(last?.role === "user");
				expect(last.content.map((part) => (part.type === "text" ? part.text : part.data))).toEqual([
					"[Preview capture of plugin plugin at draft revision 1, phone width.]",
					jpeg,
				]);
				const blind = yield* harness({ callRounds: 0, capturing: true });
				yield* complete(blind);
				expect(blind.requests[0]?.tools.map(({ name }) => name)).not.toContain("plugin_capture");
			}),
	);
	test.effect(
		"sends the newest capture as an image to a model that takes images, keeping it out of the measurement",
		() =>
			Effect.gen(function* () {
				const repository = yield* AssistantRepository;
				const session = yield* DatabaseSession;
				const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
				const setup = yield* harness({
					callRounds: 0,
					readOnly: true,
					imageInput: true,
					inputTokens: 5_000,
					captures: { second: jpeg },
				});
				const run = (turnId: string) =>
					Effect.gen(function* () {
						const service = yield* makeTestService();
						yield* service.recover();
						yield* until(
							repository
								.loadTurn(owner, turnId)
								.pipe(Effect.map((state) => state?.turn.status === "completed")),
						);
					}).pipe(withEngine(engineFor(setup.runtime)));
				const first = yield* session.transaction(
					repository.submit(owner, {
						text: "Looks off",
						capture: capture("first"),
						requestId: "capture-first",
					}),
				);
				yield* run(first.id);
				const second = yield* session.transaction(
					repository.submit(owner, {
						text: "",
						capture: capture("second"),
						requestId: "capture-second",
						conversationId: first.conversationId,
					}),
				);
				yield* run(second.id);
				const userContent = (index: number) =>
					setup.requests[index]?.prompt.content.flatMap((message) =>
						message.role === "user"
							? message.content.map((part) => (part.type === "text" ? part.text : part.data))
							: [],
					);
				expect(userContent(0)).toEqual([
					"Looks off",
					"[Preview capture of plugin plugin at draft revision 1, phone width. A newer capture replaced it, so its image is no longer available.]",
				]);
				expect(userContent(1)).toEqual([
					"Looks off",
					"[Preview capture of plugin plugin at draft revision 1, phone width. Its image is not shown.]",
					"[Preview capture of plugin plugin at draft revision 1, phone width.]",
					jpeg,
				]);
				const rows = yield* session.run((db) =>
					db
						.select({
							round: assistantUsage.round,
							model: assistantUsage.model,
							images: assistantUsage.images,
							purpose: assistantUsage.purpose,
							inputTokens: assistantUsage.inputTokens,
							characters: assistantUsage.promptCharacters,
							cacheReadTokens: assistantUsage.cacheReadTokens,
						})
						.from(assistantUsage)
						.where(eq(assistantUsage.conversationId, first.conversationId))
						.orderBy(asc(assistantUsage.createdAt)),
				);
				const request = { round: 1, model: "test", purpose: "round", inputTokens: 5_000 };
				expect(rows).toMatchObject([
					{ ...request, images: 0, cacheReadTokens: 0 },
					{ ...request, images: 1, cacheReadTokens: 0 },
				]);
				const characters = rows[1]?.characters;
				assert(typeof characters === "number", "The newest round records its prompt size");
				const latest = yield* repository.loadTurn(owner, second.id);
				expect(latest?.measurement).toEqual({ characters, tokens: 3_400 });
				yield* Effect.gen(function* () {
					const service = yield* makeTestService();
					expect(
						yield* Effect.flip(
							service.submit(owner, {
								requestId: "capture-missing",
								conversationId: AssistantConversationId.make(first.conversationId),
								capture: {
									pluginId: PluginId.make("plugin"),
									captureId: PluginCaptureId.make("first"),
								},
							}),
						),
					).toEqual(new AssistantError({ reason: { code: "capture-not-found" } }));
				}).pipe(withEngine(engineFor(setup.runtime)));
				expect(
					yield* Effect.flip(
						session.transaction(
							repository.replay(owner, {
								text: "",
								captureId: "other",
								requestId: "capture-second",
								conversationId: first.conversationId,
							}),
						),
					),
				).toEqual(new AssistantError({ reason: { code: "request-conflict" } }));
			}),
	);
	test.effect("replays a retried capture send after a newer capture replaced its capture", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const setup = yield* harness({ callRounds: 0, readOnly: true });
			const stored = new Set(["first"]);
			const sent = {
				text: "Looks off",
				requestId: "capture-retry",
				capture: { pluginId: PluginId.make("plugin"), captureId: PluginCaptureId.make("first") },
			};
			yield* Effect.gen(function* () {
				const service = yield* makeAssistantService(() => Effect.succeed("test-consent"), account, {
					ownedCapture: (_userId, captureId) =>
						Effect.succeed(
							stored.has(captureId)
								? {
										layout: "phone",
										draftRevision: 1,
										pluginId: "plugin",
										contents: new Uint8Array(),
									}
								: null,
						),
				});
				const first = yield* service.submit(owner, sent);
				stored.clear();
				expect(yield* service.submit(owner, sent)).toEqual(first);
				expect(
					yield* Effect.flip(service.submit(owner, { ...sent, requestId: "capture-retry-new" })),
				).toEqual(new AssistantError({ reason: { code: "capture-not-found" } }));
				yield* until(
					repository
						.loadTurn(owner, first.turnId)
						.pipe(Effect.map((state) => state?.turn.status === "completed")),
				);
			}).pipe(withEngine(engineFor(setup.runtime)));
		}),
	);
	test.effect("refuses new turns without Pro and persists nothing", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const setup = yield* harness();
			const before = yield* repository.recoverableTurns;
			yield* Effect.gen(function* () {
				const service = yield* makeTestService();
				expect(
					yield* Effect.flip(service.submit(owner, { text: "Summarize", requestId: "lapsed" })),
				).toEqual(entitlementRequired("pro"));
			}).pipe(provideEntitlements([]), withEngine(engineFor(setup.runtime)));
			expect(yield* repository.recoverableTurns).toEqual(before);
		}),
	);
	test.effect("account reset removes conversations, active histories and provider overrides", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const providers = yield* AssistantProviderRepository;
			const session = yield* DatabaseSession;
			const victim = UserId.make("assistant-reset-owner");
			yield* session.run((db) =>
				db
					.insert(user)
					.values({ id: victim, name: "Reset", email: "assistant-reset@example.test" }),
			);
			const turn = yield* session.transaction(
				Effect.gen(function* () {
					yield* providers.put(victim, {
						model: "test",
						encryptedApiKey: null,
						api: "openai-compatible",
						baseUrl: "https://provider.test/v1",
					});
					return yield* repository.submit(victim, { text: "Read data", requestId: "reset" });
				}),
			);
			yield* deleteUserData(victim);
			expect(yield* repository.loadTurn(victim, turn.id)).toBeNull();
			expect(yield* providers.find(victim)).toBeNull();
			expect((yield* repository.recoverableTurns).some((active) => active.userId === victim)).toBe(
				false,
			);
		}),
	);
	test.effect(
		"registers before recovery and immediately replays duplicate submits on that engine",
		() =>
			Effect.gen(function* () {
				const repository = yield* AssistantRepository;
				const setup = yield* harness({ readOnly: true });
				yield* Effect.gen(function* () {
					const service = yield* makeTestService();
					yield* Effect.scoped(
						Layer.build(
							AssistantRecoveryLive.pipe(Layer.provide(Layer.succeed(AssistantService, service))),
						),
					);
					const request = { text: "Read data", requestId: "same-request" };
					const submitted = yield* service.submit(owner, request);
					expect(yield* service.submit(owner, request)).toEqual(submitted);
					yield* service.recover();
					yield* until(
						repository
							.loadTurn(owner, submitted.turnId)
							.pipe(Effect.map((state) => state?.turn.status === "completed")),
					);
					expect(setup.writes).toHaveLength(1);
					expect(setup.generated()).toBe(2);
				}).pipe(withEngine(engineFor(setup.runtime)));
			}),
	);
});
