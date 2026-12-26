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

const assistantProviderUsage = { output: 10, cached: 600, input: 1_000 };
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
