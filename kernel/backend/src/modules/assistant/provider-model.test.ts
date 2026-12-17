import { expect } from "bun:test";

import type {
	AssistantPreviewCapturePart,
	AssistantReasoningBlock,
} from "@ryot-io/contract/modules/assistant/schemas";
import type { AgentToolDescriptor } from "@ryot-io/contract/schema/agent-tool";
import { AssistantToolCallId, PluginCaptureId, PluginId } from "@ryot-io/contract/schema/brands";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { it, layer } from "@voila.dev/effect-bun-test";
import { Effect, Fiber, Logger, Redacted, Schema, Stream } from "effect";
import { Prompt } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";
import { IpNetwork } from "effect/net";
import { TestClock } from "effect/testing";

import { withEgressPolicy } from "#platform/egress/http-client";

import {
	AssistantModel,
	AssistantModelError,
	type AssistantModelRequest,
	assistantProviderPrompt,
	promptSize,
} from "./provider-model";

const tool: AgentToolDescriptor = {
	name: "search",
	title: "Search",
	approval: "none",
	description: "Read records",
	hints: { readOnly: true, idempotent: true, destructive: false },
	input: { type: "object", required: ["query"], properties: { query: { type: "string" } } },
};
const prompt = Prompt.make([
	Prompt.makeMessage("user", { content: [Prompt.makePart("text", { text: "Read records" })] }),
]);
const request = {
	prompt,
	tools: [tool],
	maxOutputTokens: 4_096,
	provider: {
		source: "user",
		model: "local",
		apiKey: undefined,
		imageInput: false,
		check: Effect.void,
		contextWindow: 64_000,
		maxOutputTokens: 4_096,
		api: "openai-compatible",
		baseUrl: "http://127.0.0.1:11434/v1",
	},
} as const;
const replayOf = (block: AssistantReasoningBlock) => ({ block, capture: null, binding: "bound" });
const sse = (delta: unknown, finish_reason: null | string = null) =>
	`data: ${stableStringify({ created: 1, id: "response", model: "local", object: "chat.completion.chunk", choices: [{ delta, index: 0, finish_reason }] })}\n\n`;
const ChatRequest = Schema.fromJsonString(
	Schema.Struct({ messages: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)) }),
);
const collect = Effect.fn(function* (client: HttpClient.HttpClient, input: AssistantModelRequest) {
	const model = yield* AssistantModel.make.pipe(
		Effect.provideService(HttpClient.HttpClient, client),
	);
	return yield* Stream.runCollect(model.stream(input));
});
const response = () =>
	new Response(
		[
			sse({ content: "Found " }),
			sse({ content: "records" }),
			sse({
				tool_calls: [
					{
						index: 0,
						type: "function",
						id: "model-call-1",
						function: { name: "search", arguments: '{"query":' },
					},
				],
			}),
			sse({ tool_calls: [{ index: 0, function: { arguments: '"recent"}' } }] }),
			sse({}, "tool_calls"),
			"data: [DONE]\n\n",
		].join(""),
		{ headers: { "content-type": "text/event-stream" } },
	);

it.effect(
	"uses Chat Completions without authentication and assembles fragmented tool arguments without dispatch",
	() =>
		Effect.gen(function* () {
			const requests: string[] = [];
			const bodies: string[] = [];
			const client = HttpClient.make((incoming) =>
				Effect.sync(() => {
					requests.push(`${incoming.method} ${incoming.url}`);
					expect(incoming.headers["authorization"]).toBeUndefined();
					if (incoming.body._tag === "Uint8Array") {
						bodies.push(new TextDecoder().decode(incoming.body.body));
					}
					return HttpClientResponse.fromWeb(incoming, response());
				}),
			);
			const events = yield* collect(client, request);
			expect(requests).toEqual(["POST http://127.0.0.1:11434/v1/chat/completions"]);
			expect(bodies.join("")).toContain('"max_tokens":4096');
			expect(bodies.join("")).toContain('"strict":false');
			expect(
				events
					.filter((event) => event.type === "text-delta")
					.map((event) => event.text)
					.join(""),
			).toBe("Found records");
			expect(events.filter((event) => event.type === "tool-call")).toEqual([
				{
					name: "search",
					type: "tool-call",
					modelCallId: "model-call-1",
					arguments: { query: "recent" },
				},
			]);
		}),
);

it.effect(
	"enforces the shared egress policy before transport and allows an explicitly permitted local network",
	() =>
		Effect.gen(function* () {
			let transports = 0;
			const client = HttpClient.make((incoming) =>
				Effect.sync(() => {
					transports += 1;
					return HttpClientResponse.fromWeb(incoming, response());
				}),
			);
			for (const allow of [false, true]) {
				const protectedClient = withEgressPolicy(client, {
					resolver: { resolve: () => Effect.succeed(["127.0.0.1"]) },
					allowedNetworks: allow ? [IpNetwork.fromStringUnsafe("127.0.0.0/8")] : [],
				});
				const exit = yield* Effect.exit(collect(protectedClient, request));
				if (allow) {
					expect(transports).toBe(1);
				} else {
					assertExitFails(exit, new AssistantModelError({ code: "provider-failed" }));
					expect(transports).toBe(0);
				}
			}
		}),
);

it.effect(
	"returns a bounded safe error for provider diagnostics and malformed streamed arguments",
	() =>
		Effect.gen(function* () {
			for (const reply of [
				() => new Response('{"error":{"message":"secret-provider-diagnostic"}}', { status: 400 }),
				() =>
					new Response(
						sse({
							tool_calls: [
								{
									index: 0,
									id: "bad",
									type: "function",
									function: { name: "search", arguments: "invalid-json" },
								},
							],
						}) +
							sse({}, "tool_calls") +
							"data: [DONE]\n\n",
						{ headers: { "content-type": "text/event-stream" } },
					),
			]) {
				const client = HttpClient.make((incoming) =>
					Effect.sync(() => HttpClientResponse.fromWeb(incoming, reply())),
				);
				const fiber = yield* collect(client, request).pipe(Effect.forkChild);
				yield* TestClock.adjust("1 hour");
				const exit = yield* Fiber.await(fiber);
				assertExitFails(exit, new AssistantModelError({ code: "provider-failed" }));
				expect(stableStringify(exit)).not.toContain("secret-provider-diagnostic");
			}
		}),
);

const providerLogMessages: unknown[] = [];
const providerLogLayer = Logger.layer([
	Logger.make<unknown, void>((options) => {
		providerLogMessages.push(options.message);
	}),
]);

layer(providerLogLayer)((test) => {
	test.effect("logs provider diagnostics without exposing them in the failure", () =>
		Effect.gen(function* () {
			const client = HttpClient.make((incoming) =>
				Effect.succeed(
					HttpClientResponse.fromWeb(
						incoming,
						new Response('{"error":{"message":"secret-provider-diagnostic"}}', { status: 400 }),
					),
				),
			);
			const exit = yield* Effect.exit(collect(client, request));
			assertExitFails(exit, new AssistantModelError({ code: "provider-failed" }));
			expect(stableStringify(providerLogMessages)).toContain("secret-provider-diagnostic");
			expect(stableStringify(exit)).not.toContain("secret-provider-diagnostic");
		}),
	);
});

const streamedToolArguments = (chunks: number, text: string) =>
	HttpClient.make((incoming) =>
		Effect.succeed(
			HttpClientResponse.fromWeb(
				incoming,
				new Response(
					[
						sse({
							tool_calls: [
								{
									index: 0,
									type: "function",
									id: "model-call-1",
									function: { name: "search", arguments: '{"query":"' },
								},
							],
						}),
						...Array.from({ length: chunks }, () =>
							sse({ tool_calls: [{ index: 0, function: { arguments: text } }] }),
						),
						sse({ tool_calls: [{ index: 0, function: { arguments: '"}' } }] }),
						sse({}, "tool_calls"),
						"data: [DONE]\n\n",
					].join(""),
					{ headers: { "content-type": "text/event-stream" } },
				),
			),
		),
	);

it.effect("streams tool arguments of any size without a byte cap", () =>
	Effect.gen(function* () {
		const events = yield* collect(streamedToolArguments(20_000, "x".repeat(32)), request);
		expect(events.filter((event) => event.type === "tool-call")).toEqual([
			{
				name: "search",
				type: "tool-call",
				modelCallId: "model-call-1",
				arguments: { query: "x".repeat(640_000) },
			},
		]);
	}),
);

const failing = (status: number, body: string) =>
	new Response(`{"error":{"message":"${body}"}}`, { status });

it.effect(
	"retries transient failures and empty streams before output and reports the prompt's measured size",
	() =>
		Effect.gen(function* () {
			let transports = 0;
			const client = HttpClient.make((incoming) =>
				Effect.sync(() => {
					transports += 1;
					if (transports === 1) {
						return HttpClientResponse.fromWeb(incoming, failing(503, "overloaded"));
					}
					if (transports === 2) {
						return HttpClientResponse.fromWeb(
							incoming,
							new Response(
								`data: ${stableStringify({ created: 1, choices: [], id: "response", model: "local", object: "chat.completion.chunk", error: { code: 502, message: "Provider returned an empty response" } })}\n\ndata: [DONE]\n\n`,
								{ headers: { "content-type": "text/event-stream" } },
							),
						);
					}
					return HttpClientResponse.fromWeb(
						incoming,
						new Response(
							sse({ content: "done" }) +
								sse({}, "stop") +
								`data: ${stableStringify({ created: 1, choices: [], id: "response", model: "local", object: "chat.completion.chunk", usage: { total_tokens: 1_244, prompt_tokens: 1_234, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 1_000 }, completion_tokens_details: { reasoning_tokens: 4 } } })}\n\n` +
								"data: [DONE]\n\n",
							{ headers: { "content-type": "text/event-stream" } },
						),
					);
				}),
			);
			const fiber = yield* collect(client, request).pipe(Effect.forkChild);
			for (const _ of [1, 2]) {
				yield* TestClock.adjust("1 minute");
			}
			const events = yield* Fiber.join(fiber);
			expect(transports).toBe(3);
			expect(events.at(-1)).toEqual({
				reason: "stop",
				type: "finish",
				usage: {
					outputTokens: { text: 6, total: 10, reasoning: 4 },
					inputTokens: { total: 1_234, uncached: 234, cacheRead: 1_000, cacheWrite: undefined },
				},
			});
		}),
);

it.effect("checks sharing again before transmitting a retry", () =>
	Effect.gen(function* () {
		let transmissions = 0;
		const http = HttpClient.make((incoming) =>
			Effect.sync(() => {
				transmissions++;
				return HttpClientResponse.fromWeb(incoming, failing(503, "busy"));
			}),
		);
		const check = Effect.suspend(() =>
			transmissions === 0 ? Effect.void : Effect.fail("revoked"),
		);
		const fiber = yield* collect(http, {
			...request,
			provider: { ...request.provider, check },
		}).pipe(Effect.forkChild);
		yield* TestClock.adjust("1 minute");
		assertExitFails(
			yield* Fiber.await(fiber),
			new AssistantModelError({ code: "provider-failed" }),
		);
		expect(transmissions).toBe(1);
	}),
);
it.effect("reports a context overflow without retrying and gives up on persistent failures", () =>
	Effect.gen(function* () {
		let transports = 0;
		const overflow = HttpClient.make((incoming) =>
			Effect.sync(() => {
				transports += 1;
				return HttpClientResponse.fromWeb(
					incoming,
					failing(400, "This model's maximum context length is 65536 tokens"),
				);
			}),
		);
		assertExitFails(
			yield* Effect.exit(collect(overflow, request)),
			new AssistantModelError({ code: "context-overflow" }),
		);
		expect(transports).toBe(1);
		const unavailable = HttpClient.make((incoming) =>
			Effect.succeed(HttpClientResponse.fromWeb(incoming, failing(503, "overloaded"))),
		);
		const stalled = HttpClient.make(() => Effect.never);
		for (const client of [unavailable, stalled]) {
			const fiber = yield* collect(client, request).pipe(Effect.forkChild);
			yield* TestClock.adjust("1 hour");
			assertExitFails(
				yield* Fiber.await(fiber),
				new AssistantModelError({ code: "provider-failed" }),
			);
		}
	}),
);

it.effect("sanitizes transport defects without exposing provider diagnostics", () =>
	Effect.gen(function* () {
		const client = HttpClient.make(() => Effect.die("secret-provider-diagnostic"));
		const exit = yield* Effect.exit(collect(client, request));
		assertExitFails(exit, new AssistantModelError({ code: "provider-failed" }));
		expect(stableStringify(exit)).not.toContain("secret-provider-diagnostic");
	}),
);

it.effect("replays a round as one assistant message with its reasoning, text and tool calls", () =>
	Effect.gen(function* () {
		const bodies: string[] = [];
		const client = HttpClient.make((incoming) =>
			Effect.sync(() => {
				if (incoming.body._tag === "Uint8Array") {
					bodies.push(new TextDecoder().decode(incoming.body.body));
				}
				return HttpClientResponse.fromWeb(
					incoming,
					new Response(
						[
							sse({ reasoning_content: "Need the " }),
							sse({ reasoning_content: "records." }),
							sse({
								tool_calls: [
									{
										index: 0,
										type: "function",
										id: "model-call-1",
										function: { name: "search", arguments: '{"query":"recent"}' },
									},
								],
							}),
							sse({}, "tool_calls"),
							"data: [DONE]\n\n",
						].join(""),
						{ headers: { "content-type": "text/event-stream" } },
					),
				);
			}),
		);
		const events = yield* collect(client, request);
		const reasoning = events.filter((event) => event.type === "reasoning-delta");
		const replay = { field: "reasoning_content", format: "openai-compatible" } as const;
		expect(reasoning).toEqual([
			{ replay, text: "Need the ", type: "reasoning-delta", id: "response_reasoning" },
			{ replay, text: "records.", type: "reasoning-delta", id: "response_reasoning" },
		]);
		const call = {
			kind: "tool",
			tool: "search",
			requiresApproval: false,
			modelCallId: "model-call-1",
			arguments: { query: "recent" },
			id: AssistantToolCallId.make("turn:1:0"),
		} as const;
		yield* collect(client, {
			...request,
			prompt: assistantProviderPrompt(
				"system",
				null,
				[
					{ role: "user", parts: [{ kind: "text", text: "Read records" }] },
					{
						role: "assistant",
						parts: [
							{ kind: "reasoning", replay: replayOf(replay), text: "Need the records." },
							{ kind: "text", text: "Checking." },
						],
					},
					{ role: "assistant", parts: [{ call, kind: "tool-call" }] },
					{
						role: "tool",
						parts: [
							{ kind: "tool-result", toolCallId: call.id, result: { value: [], truncated: false } },
						],
					},
				],
				null,
				null,
			),
		});
		const followUp = yield* Schema.decodeUnknownEffect(ChatRequest)(bodies[1]);
		const assistant = followUp.messages.filter((message) => message["role"] === "assistant");
		expect(assistant).toHaveLength(1);
		expect(assistant[0]).toMatchObject({
			content: "Checking.",
			tool_calls: [{ id: "model-call-1" }],
			reasoning_content: "Need the records.",
		});
	}),
);

it.effect(
	"sends the compaction summary, stored-output previews and instructions as model-visible text",
	() =>
		Effect.gen(function* () {
			const bodies: string[] = [];
			const client = HttpClient.make((incoming) =>
				Effect.sync(() => {
					if (incoming.body._tag === "Uint8Array") {
						bodies.push(new TextDecoder().decode(incoming.body.body));
					}
					return HttpClientResponse.fromWeb(incoming, response());
				}),
			);
			const call = {
				kind: "tool",
				tool: "search",
				requiresApproval: false,
				modelCallId: "model-call-1",
				arguments: { query: "recent" },
				id: AssistantToolCallId.make("turn:1:0"),
			} as const;
			yield* collect(client, {
				...request,
				prompt: assistantProviderPrompt(
					"system",
					"Earlier work",
					[
						{ role: "assistant", parts: [{ call, kind: "tool-call" }] },
						{
							role: "tool",
							parts: [
								{
									kind: "tool-result",
									toolCallId: call.id,
									result: {
										lines: 4_000,
										bytes: 90_000,
										outputId: call.id,
										tail: "last line",
										head: "first lines",
										truncated: "retained",
										producerLimited: false,
									},
								},
							],
						},
						{ role: "user", parts: [{ kind: "instruction", text: "Continue where you stopped." }] },
					],
					null,
					null,
				),
			});
			const sent = yield* Schema.decodeUnknownEffect(ChatRequest)(bodies[0]);
			expect(sent.messages.map((message) => [message["role"], message["content"]])).toEqual([
				["system", "system"],
				[
					"user",
					"<conversation-summary>\nEarlier work\n</conversation-summary>\nThis summarizes the earlier part of this conversation, which is no longer shown.",
				],
				["assistant", null],
				[
					"tool",
					'first lines\n[Output too large to show in full: 4000 lines, 90000 bytes. Showing the first 1 lines and the end. Read the rest with read_result({ outputId: "turn:1:0", offset }) or search it with a pattern.]\nlast line',
				],
				["user", "Continue where you stopped."],
			]);
		}),
);

const capture = (captureId: string, draftRevision: number): AssistantPreviewCapturePart => ({
	draftRevision,
	layout: "phone",
	kind: "preview-capture",
	pluginId: PluginId.make("reading-log"),
	captureId: PluginCaptureId.make(captureId),
});
const captureHistory = [
	{ role: "user", parts: [{ kind: "text", text: "Looks off" }, capture("first", 1)] },
	{ role: "assistant", parts: [{ kind: "text", text: "Fixed." }] },
	{ role: "user", parts: [capture("second", 2)] },
] as const;
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const captions = (value: Prompt.Prompt) =>
	value.content.flatMap((message) =>
		message.role === "user"
			? [message.content.map((part) => (part.type === "text" ? part.text : part.type))]
			: [],
	);

it.effect("sends only the newest capture as a JPEG image and captions every capture", () =>
	Effect.gen(function* () {
		const bodies: string[] = [];
		const client = HttpClient.make((incoming) =>
			Effect.sync(() => {
				if (incoming.body._tag === "Uint8Array") {
					bodies.push(new TextDecoder().decode(incoming.body.body));
				}
				return HttpClientResponse.fromWeb(incoming, response());
			}),
		);
		const sent = assistantProviderPrompt(
			"system",
			null,
			captureHistory,
			{ data: jpeg, captureId: "second" },
			null,
		);
		yield* collect(client, { ...request, prompt: sent });
		const body = yield* Schema.decodeUnknownEffect(ChatRequest)(bodies[0]);
		expect(body.messages.filter((message) => message["role"] === "user")).toEqual([
			{
				role: "user",
				content:
					"Looks off\n[Preview capture of plugin reading-log at draft revision 1, phone width. Its image is not shown.]",
			},
			{
				role: "user",
				content: [
					{
						type: "text",
						text: "[Preview capture of plugin reading-log at draft revision 2, phone width.]",
					},
					{
						type: "image_url",
						image_url: { detail: "auto", url: "data:image/jpeg;base64,/9j/2Q==" },
					},
				],
			},
		]);
		const omitted = promptSize(
			assistantProviderPrompt("system", null, captureHistory, null, null),
			[tool],
		);
		expect(promptSize(sent, [tool])).toEqual({
			images: 1,
			characters: omitted.characters - " Its image is not shown.".length,
		});
	}),
);

it.effect(
	"captions captures without images when the model takes none, and a replaced newest capture as replaced",
	() =>
		Effect.sync(() => {
			const omitted = assistantProviderPrompt("system", null, captureHistory, null, null);
			expect(captions(omitted)).toEqual([
				[
					"Looks off",
					"[Preview capture of plugin reading-log at draft revision 1, phone width. Its image is not shown.]",
				],
				[
					"[Preview capture of plugin reading-log at draft revision 2, phone width. Its image is not shown.]",
				],
			]);
			expect(promptSize(omitted, []).images).toBe(0);
			const replaced = assistantProviderPrompt(
				"system",
				null,
				captureHistory,
				{ data: null, captureId: "second" },
				null,
			);
			expect(captions(replaced).at(-1)).toEqual([
				"[Preview capture of plugin reading-log at draft revision 2, phone width. A newer capture replaced it, so its image is no longer available.]",
			]);
			const stale = assistantProviderPrompt(
				"system",
				null,
				captureHistory,
				{ data: jpeg, captureId: "first" },
				null,
			);
			expect(promptSize(stale, []).images).toBe(0);
		}),
);

const captureCall = (index: number) =>
	({
		kind: "tool",
		arguments: {},
		tool: "plugin_capture",
		requiresApproval: false,
		modelCallId: `model-call-${index}`,
		id: AssistantToolCallId.make(`turn:1:${index}`),
	}) as const;
const captureResult = (index: number) =>
	({
		kind: "tool-result",
		toolCallId: captureCall(index).id,
		result: { truncated: false, value: { layout: "phone" } },
	}) as const;

it.effect(
	"follows a round's tool results with the captures its tools returned, as a user message",
	() =>
		Effect.sync(() => {
			const round = [
				{ role: "user", parts: [{ kind: "text", text: "How does it look?" }] },
				{
					role: "assistant",
					parts: [
						{ kind: "tool-call", call: captureCall(0) },
						{ kind: "tool-call", call: captureCall(1) },
					],
				},
				{ role: "tool", parts: [captureResult(0), capture("older", 2)] },
				{ role: "tool", parts: [captureResult(1), capture("newest", 3)] },
			] as const;
			const image = { data: jpeg, captureId: "newest" };
			const current = assistantProviderPrompt("system", null, round, image, null);
			expect(current.content.map((message) => message.role)).toEqual([
				"system",
				"user",
				"assistant",
				"tool",
				"tool",
				"user",
			]);
			expect(captions(current).at(-1)).toEqual([
				"[Preview capture of plugin reading-log at draft revision 2, phone width. Its image is not shown.]",
				"[Preview capture of plugin reading-log at draft revision 3, phone width.]",
				"file",
			]);
			expect(promptSize(current, []).images).toBe(1);
			const answered = assistantProviderPrompt(
				"system",
				null,
				[...round, { role: "assistant", parts: [{ kind: "text", text: "The header wraps." }] }],
				image,
				null,
			);
			expect(answered.content.map((message) => message.role).slice(3)).toEqual([
				"tool",
				"tool",
				"user",
				"assistant",
			]);
		}),
);

it.effect(
	"keeps a round's tool results together across an approval that adds no prompt content",
	() =>
		Effect.sync(() => {
			const approved = {
				...captureCall(1),
				requiresApproval: true,
				tool: "plugin_activate",
			} as const;
			const kept = assistantProviderPrompt(
				"system",
				null,
				[
					{
						role: "assistant",
						parts: [
							{ kind: "tool-call", call: captureCall(0) },
							{ call: approved, kind: "tool-call" },
						],
					},
					{ role: "tool", parts: [captureResult(0), capture("newest", 3)] },
					{
						role: "user",
						parts: [
							{ revision: 1, kind: "approval", decision: "approve", toolCallId: approved.id },
						],
					},
					{
						role: "tool",
						parts: [
							{
								kind: "tool-result",
								toolCallId: approved.id,
								result: { value: null, truncated: false },
							},
						],
					},
				],
				null,
				null,
			);
			expect(kept.content.map((message) => message.role)).toEqual([
				"system",
				"assistant",
				"tool",
				"tool",
				"user",
			]);
			expect(captions(kept)).toEqual([
				[
					"[Preview capture of plugin reading-log at draft revision 3, phone width. Its image is not shown.]",
				],
			]);
		}),
);

const anthropicEvent = (type: string, data: Readonly<Record<string, unknown>>) =>
	`event: ${type}\ndata: ${stableStringify({ type, ...data })}\n\n`;
const anthropicResponse = () =>
	new Response(
		[
			anthropicEvent("message_start", {
				message: {
					content: [],
					id: "msg_1",
					type: "message",
					role: "assistant",
					stop_reason: null,
					stop_sequence: null,
					model: "claude-test",
					usage: {
						input_tokens: 50,
						output_tokens: 1,
						cache_read_input_tokens: 800,
						cache_creation_input_tokens: 150,
					},
				},
			}),
			anthropicEvent("content_block_start", {
				index: 0,
				content_block: { thinking: "", signature: "", type: "thinking" },
			}),
			anthropicEvent("content_block_delta", {
				index: 0,
				delta: { type: "thinking_delta", thinking: "Need records." },
			}),
			anthropicEvent("content_block_delta", {
				index: 0,
				delta: { signature: "signed-1", type: "signature_delta" },
			}),
			anthropicEvent("content_block_stop", { index: 0 }),
			anthropicEvent("content_block_start", {
				index: 1,
				content_block: { data: "hidden-1", type: "redacted_thinking" },
			}),
			anthropicEvent("content_block_stop", { index: 1 }),
			anthropicEvent("content_block_start", {
				index: 2,
				content_block: { text: "", type: "text" },
			}),
			anthropicEvent("content_block_delta", {
				index: 2,
				delta: { text: "Checking.", type: "text_delta" },
			}),
			anthropicEvent("content_block_stop", { index: 2 }),
			anthropicEvent("content_block_start", {
				index: 3,
				content_block: { input: {}, id: "toolu_1", name: "search", type: "tool_use" },
			}),
			anthropicEvent("content_block_delta", {
				index: 3,
				delta: { type: "input_json_delta", partial_json: '{"query":"recent"}' },
			}),
			anthropicEvent("content_block_stop", { index: 3 }),
			anthropicEvent("message_delta", {
				usage: { output_tokens: 30 },
				delta: { stop_sequence: null, stop_reason: "tool_use" },
			}),
			anthropicEvent("message_stop", {}),
		].join(""),
		{ headers: { "content-type": "text/event-stream" } },
	);
const AnthropicRequest = Schema.fromJsonString(
	Schema.Struct({
		system: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
		messages: Schema.Array(
			Schema.Struct({
				role: Schema.String,
				content: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
			}),
		),
	}),
);

it.effect(
	"streams the Anthropic Messages API with adaptive thinking, cache breakpoints and replayable reasoning",
	() =>
		Effect.gen(function* () {
			const requests: string[] = [];
			const bodies: string[] = [];
			const client = HttpClient.make((incoming) =>
				Effect.sync(() => {
					requests.push(`${incoming.method} ${incoming.url}`);
					expect(incoming.headers["x-api-key"]).toBe("anthropic-key");
					if (incoming.body._tag === "Uint8Array") {
						bodies.push(new TextDecoder().decode(incoming.body.body));
					}
					return HttpClientResponse.fromWeb(incoming, anthropicResponse());
				}),
			);
			const anthropic = {
				...request,
				provider: {
					...request.provider,
					imageInput: true,
					api: "anthropic",
					model: "claude-test",
					baseUrl: "https://anthropic.test",
					apiKey: Redacted.make("anthropic-key"),
				},
			} as const;
			const events = yield* collect(client, anthropic);
			expect(requests).toEqual(["POST https://anthropic.test/v1/messages"]);
			const first = yield* Schema.decodeUnknownEffect(
				Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
			)(bodies[0]);
			expect(first).toMatchObject({
				stream: true,
				max_tokens: 4_096,
				model: "claude-test",
				thinking: { type: "adaptive", display: "summarized" },
			});
			expect(first).not.toHaveProperty("temperature");
			expect(first).not.toHaveProperty("output_config");
			expect(events.filter((event) => event.type !== "text-delta")).toEqual([
				{ id: "0", text: "Need records.", type: "reasoning-delta" },
				{
					id: "0",
					text: "",
					type: "reasoning-delta",
					replay: { format: "anthropic", signature: "signed-1" },
				},
				{
					id: "1",
					text: "",
					type: "reasoning-delta",
					replay: { data: "hidden-1", format: "anthropic-redacted" },
				},
				{
					name: "search",
					type: "tool-call",
					modelCallId: "toolu_1",
					arguments: { query: "recent" },
				},
				{
					type: "finish",
					reason: "tool-calls",
					usage: {
						outputTokens: { total: 30 },
						inputTokens: { total: 1_000, uncached: 50, cacheRead: 800, cacheWrite: 150 },
					},
				},
			]);
			const call = {
				kind: "tool",
				tool: "search",
				modelCallId: "toolu_1",
				requiresApproval: false,
				arguments: { query: "recent" },
				id: AssistantToolCallId.make("turn:1:0"),
			} as const;
			yield* collect(client, {
				...anthropic,
				prompt: assistantProviderPrompt(
					"system",
					null,
					[
						{ role: "user", parts: [{ kind: "text", text: "Earlier" }] },
						{ role: "assistant", parts: [{ kind: "text", text: "Earlier reply." }] },
						{ role: "user", parts: [{ kind: "text", text: "Read records" }, capture("newest", 2)] },
						{
							role: "assistant",
							parts: [
								{
									kind: "reasoning",
									text: "Need records.",
									replay: replayOf({ format: "anthropic", signature: "signed-1" }),
								},
								{
									text: "",
									kind: "reasoning",
									replay: replayOf({ data: "hidden-1", format: "anthropic-redacted" }),
								},
								{ kind: "text", text: "Checking." },
							],
						},
						{ role: "assistant", parts: [{ call, kind: "tool-call" }] },
						{
							role: "tool",
							parts: [
								{
									kind: "tool-result",
									toolCallId: call.id,
									result: { value: [], truncated: false },
								},
							],
						},
					],
					{ data: jpeg, captureId: "newest" },
					2,
				),
			});
			const followUp = yield* Schema.decodeUnknownEffect(AnthropicRequest)(bodies[1]);
			expect(followUp.system).toEqual([
				{ type: "text", text: "system", cache_control: { type: "ephemeral" } },
			]);
			const blocks = followUp.messages.map(({ role, content }) => ({
				role,
				content: content.map((block) => ({
					type: block["type"],
					cached: block["cache_control"] !== undefined && block["cache_control"] !== null,
				})),
			}));
			expect(blocks).toEqual([
				{ role: "user", content: [{ type: "text", cached: false }] },
				{ role: "assistant", content: [{ type: "text", cached: true }] },
				{
					role: "user",
					content: [
						{ type: "text", cached: false },
						{ type: "text", cached: false },
						{ type: "image", cached: false },
					],
				},
				{
					role: "assistant",
					content: [
						{ cached: false, type: "thinking" },
						{ cached: false, type: "redacted_thinking" },
						{ type: "text", cached: false },
						{ cached: false, type: "tool_use" },
					],
				},
				{ role: "user", content: [{ cached: true, type: "tool_result" }] },
			]);
			expect(followUp.messages[3]?.content.slice(0, 2)).toEqual([
				{ type: "thinking", signature: "signed-1", thinking: "Need records." },
				{ data: "hidden-1", type: "redacted_thinking" },
			]);
			expect(followUp.messages[2]?.content[2]).toMatchObject({
				type: "image",
				source: { type: "base64", data: "/9j/2Q==", media_type: "image/jpeg" },
			});
		}),
);

const anthropicBlock = (
	index: number,
	content: Readonly<Record<string, unknown>>,
	delta: unknown,
) =>
	anthropicEvent("content_block_start", { index, content_block: content }) +
	anthropicEvent("content_block_delta", { index, delta }) +
	anthropicEvent("content_block_stop", { index });
const anthropicThinking = (index: number, text: string) =>
	anthropicEvent("content_block_start", {
		index,
		content_block: { thinking: "", signature: "", type: "thinking" },
	}) +
	anthropicEvent("content_block_delta", {
		index,
		delta: { thinking: text, type: "thinking_delta" },
	}) +
	anthropicEvent("content_block_delta", {
		index,
		delta: { type: "signature_delta", signature: `signed-${index}` },
	}) +
	anthropicEvent("content_block_stop", { index });
const anthropicToolUse = (index: number, id: string) =>
	anthropicBlock(
		index,
		{ id, input: {}, name: "search", type: "tool_use" },
		{ type: "input_json_delta", partial_json: '{"query":"recent"}' },
	);
const searchCall = (index: number) =>
	({
		kind: "tool",
		tool: "search",
		requiresApproval: false,
		modelCallId: `toolu_${index}`,
		arguments: { query: "recent" },
		id: AssistantToolCallId.make(`turn:1:${index}`),
	}) as const;
const signedThought = (text: string, signature: string) => ({
	text,
	kind: "reasoning" as const,
	replay: replayOf({ signature, format: "anthropic" }),
});

it.effect(
	"keeps an Anthropic round's thinking, text and tool calls in stream order, in events and replay",
	() =>
		Effect.gen(function* () {
			const bodies: string[] = [];
			const client = HttpClient.make((incoming) =>
				Effect.sync(() => {
					if (incoming.body._tag === "Uint8Array") {
						bodies.push(new TextDecoder().decode(incoming.body.body));
					}
					return HttpClientResponse.fromWeb(
						incoming,
						new Response(
							[
								anthropicEvent("message_start", {
									message: {
										content: [],
										id: "msg_2",
										type: "message",
										role: "assistant",
										stop_reason: null,
										stop_sequence: null,
										model: "claude-test",
										usage: { input_tokens: 10, output_tokens: 1 },
									},
								}),
								anthropicThinking(0, "First."),
								anthropicBlock(
									1,
									{ text: "", type: "text" },
									{ text: "check X", type: "text_delta" },
								),
								anthropicToolUse(2, "toolu_1"),
								anthropicThinking(3, "Second."),
								anthropicBlock(
									4,
									{ text: "", type: "text" },
									{ text: "and Y", type: "text_delta" },
								),
								anthropicToolUse(5, "toolu_2"),
								anthropicEvent("message_delta", {
									usage: { output_tokens: 9 },
									delta: { stop_sequence: null, stop_reason: "tool_use" },
								}),
								anthropicEvent("message_stop", {}),
							].join(""),
							{ headers: { "content-type": "text/event-stream" } },
						),
					);
				}),
			);
			const anthropic = {
				...request,
				provider: {
					...request.provider,
					api: "anthropic",
					model: "claude-test",
					baseUrl: "https://anthropic.test",
				},
			} as const;
			const events = yield* collect(client, anthropic);
			expect(
				events.flatMap((event) => {
					if (event.type === "finish") {
						return [];
					}
					return [event.type === "tool-call" ? event.modelCallId : event.text];
				}),
			).toEqual(["First.", "", "check X", "toolu_1", "Second.", "", "and Y", "toolu_2"]);
			yield* collect(client, {
				...anthropic,
				prompt: assistantProviderPrompt(
					"system",
					null,
					[
						{ role: "user", parts: [{ kind: "text", text: "Read records" }] },
						{
							role: "assistant",
							parts: [
								signedThought("First.", "signed-0"),
								{ kind: "text", text: "check X" },
								{ kind: "tool-call", call: searchCall(1) },
								signedThought("Second.", "signed-3"),
								{ kind: "text", text: "and Y" },
								{ kind: "tool-call", call: searchCall(2) },
								{ kind: "tool-call-slot", toolCallId: AssistantToolCallId.make("turn:1:9") },
							],
						},
						{
							role: "tool",
							parts: [1, 2].map((index) => ({
								kind: "tool-result" as const,
								toolCallId: searchCall(index).id,
								result: { value: [], truncated: false as const },
							})),
						},
					],
					null,
					0,
				),
			});
			const followUp = yield* Schema.decodeUnknownEffect(AnthropicRequest)(bodies[1]);
			expect(
				followUp.messages[1]?.content.map((content) => ({
					type: content["type"],
					text: content["text"] ?? content["thinking"] ?? content["id"],
				})),
			).toEqual([
				{ text: "First.", type: "thinking" },
				{ type: "text", text: "check X" },
				{ text: "toolu_1", type: "tool_use" },
				{ text: "Second.", type: "thinking" },
				{ type: "text", text: "and Y" },
				{ text: "toolu_2", type: "tool_use" },
			]);
		}),
);
