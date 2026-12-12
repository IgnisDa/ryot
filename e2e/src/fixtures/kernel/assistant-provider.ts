import type { JsonValue } from "@ryot-io/contract/schema/json";
import { startFakeHttpServerScoped } from "@ryot-io/testing/fake-http-server";
import { randomUuid } from "@ryot-io/testing/random";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Effect } from "effect";
import type { SecureRandom } from "effect/crypto";

export type AssistantProviderReply =
	{ readonly text: string } | { readonly name: string; readonly arguments: JsonValue };

export const startAssistantProvider = <E, R>(
	reply: () => Effect.Effect<AssistantProviderReply, E, R>,
) =>
	Effect.gen(function* () {
		const context = yield* Effect.context<R | SecureRandom.SecureRandom>();
		return yield* startFakeHttpServerScoped((url) =>
			Effect.gen(function* () {
				if (url.pathname !== "/v1/chat/completions") {
					return new Response(null, { status: 404 });
				}
				const next = yield* reply().pipe(Effect.orDie);
				const callId = yield* randomUuid;
				const tool = "name" in next;
				const argumentsJson = tool ? stableStringify(next.arguments) : "";
				const split = Math.floor(argumentsJson.length / 2);
				const delta = tool
					? {
							tool_calls: [
								{
									index: 0,
									id: callId,
									type: "function",
									function: { name: next.name, arguments: argumentsJson.slice(0, split) },
								},
							],
						}
					: { content: next.text };

				const continuation = tool
					? chunk(
							{ tool_calls: [{ index: 0, function: { arguments: argumentsJson.slice(split) } }] },
							null,
						)
					: "";
				return new Response(
					`${chunk(delta, null)}${continuation}${chunk({}, tool ? "tool_calls" : "stop")}${usage}data: [DONE]\n\n`,
					{ headers: { "content-type": "text/event-stream" } },
				);
			}).pipe(Effect.provide(context)),
		);
	});

export const assistantProviderUsage = { output: 10, cached: 600, input: 1_000 };
const usage = `data: ${stableStringify({
	created: 1,
	choices: [],
	model: "local",
	id: "local-response",
	object: "chat.completion.chunk",
	usage: {
		prompt_tokens: assistantProviderUsage.input,
		completion_tokens: assistantProviderUsage.output,
		prompt_tokens_details: { cached_tokens: assistantProviderUsage.cached },
		total_tokens: assistantProviderUsage.input + assistantProviderUsage.output,
	},
})}\n\n`;
const chunk = (value: unknown, finish: null | string) =>
	`data: ${stableStringify({ created: 1, model: "local", id: "local-response", object: "chat.completion.chunk", choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`;

const anthropicEvent = (type: string, data: Readonly<Record<string, unknown>>) =>
	`event: ${type}\ndata: ${stableStringify({ type, ...data })}\n\n`;

export const startAnthropicProvider = <E, R>(
	reply: () => Effect.Effect<AssistantProviderReply, E, R>,
) =>
	Effect.gen(function* () {
		const context = yield* Effect.context<R | SecureRandom.SecureRandom>();
		let replies = 0;
		return yield* startFakeHttpServerScoped((url) =>
			Effect.gen(function* () {
				if (url.pathname !== "/v1/messages") {
					return new Response(null, { status: 404 });
				}
				const next = yield* reply().pipe(Effect.orDie);
				const callId = yield* randomUuid;
				const signature = `signed-${replies++}`;
				const tool = "name" in next;
				const answer = tool
					? [
							anthropicEvent("content_block_start", {
								index: 1,
								content_block: { input: {}, id: callId, name: next.name, type: "tool_use" },
							}),
							anthropicEvent("content_block_delta", {
								index: 1,
								delta: { type: "input_json_delta", partial_json: stableStringify(next.arguments) },
							}),
						]
					: [
							anthropicEvent("content_block_start", {
								index: 1,
								content_block: { text: "", type: "text" },
							}),
							anthropicEvent("content_block_delta", {
								index: 1,
								delta: { text: next.text, type: "text_delta" },
							}),
						];
				return new Response(
					[
						anthropicEvent("message_start", {
							message: {
								content: [],
								type: "message",
								model: "claude",
								role: "assistant",
								stop_reason: null,
								id: "local-message",
								stop_sequence: null,
								usage: {
									output_tokens: 1,
									cache_read_input_tokens: assistantProviderUsage.cached,
									input_tokens: assistantProviderUsage.input - assistantProviderUsage.cached,
								},
							},
						}),
						anthropicEvent("content_block_start", {
							index: 0,
							content_block: { thinking: "", signature: "", type: "thinking" },
						}),
						anthropicEvent("content_block_delta", {
							index: 0,
							delta: { type: "thinking_delta", thinking: "Planning the reply." },
						}),
						anthropicEvent("content_block_delta", {
							index: 0,
							delta: { signature, type: "signature_delta" },
						}),
						anthropicEvent("content_block_stop", { index: 0 }),
						...answer,
						anthropicEvent("content_block_stop", { index: 1 }),
						anthropicEvent("message_delta", {
							usage: { output_tokens: assistantProviderUsage.output },
							delta: { stop_sequence: null, stop_reason: tool ? "tool_use" : "end_turn" },
						}),
						anthropicEvent("message_stop", {}),
					].join(""),
					{ headers: { "content-type": "text/event-stream" } },
				);
			}).pipe(Effect.provide(context)),
		);
	});
