import { expect } from "bun:test";

import type { AssistantPreviewCapturePart } from "@ryot-io/contract/modules/assistant/schemas";
import type { AgentToolDescriptor } from "@ryot-io/contract/schema/agent-tool";
import { AssistantToolCallId, PluginCaptureId, PluginId } from "@ryot-io/contract/schema/brands";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { it, layer } from "@voila.dev/effect-bun-test";
import { Effect, Fiber, Logger, Schema, Stream } from "effect";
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
		contextWindow: 64_000,
		maxOutputTokens: 4_096,
		baseUrl: "http://127.0.0.1:11434/v1",
	},
} as const;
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
								`data: ${stableStringify({ created: 1, choices: [], id: "response", model: "local", object: "chat.completion.chunk", usage: { total_tokens: 1_235, prompt_tokens: 1_234, completion_tokens: 1 } })}\n\n` +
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
			expect(events.at(-1)).toEqual({ type: "finish", reason: "stop", inputTokens: 1_234 });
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
		expect(reasoning).toEqual([
			{ text: "Need the ", type: "reasoning-delta", field: "reasoning_content" },
			{ text: "records.", type: "reasoning-delta", field: "reasoning_content" },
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
					{ role: "assistant", parts: [{ kind: "text", text: "Checking." }] },
					{
						role: "assistant",
						parts: [
							{ call, kind: "tool-call" },
							{ kind: "reasoning", text: "Need the records.", field: "reasoning_content" },
						],
					},
					{
						role: "tool",
						parts: [
							{ kind: "tool-result", toolCallId: call.id, result: { value: [], truncated: false } },
						],
					},
				],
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
		const sent = assistantProviderPrompt("system", null, captureHistory, {
			data: jpeg,
			captureId: "second",
		});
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
		const omitted = promptSize(assistantProviderPrompt("system", null, captureHistory, null), [
			tool,
		]);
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
			const omitted = assistantProviderPrompt("system", null, captureHistory, null);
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
			const replaced = assistantProviderPrompt("system", null, captureHistory, {
				data: null,
				captureId: "second",
			});
			expect(captions(replaced).at(-1)).toEqual([
				"[Preview capture of plugin reading-log at draft revision 2, phone width. A newer capture replaced it, so its image is no longer available.]",
			]);
			const stale = assistantProviderPrompt("system", null, captureHistory, {
				data: jpeg,
				captureId: "first",
			});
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
			const current = assistantProviderPrompt("system", null, round, image);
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
