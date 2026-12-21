import { AnthropicClient, AnthropicLanguageModel } from "@effect/ai-anthropic";
import {
	OpenAiClient as OpenAiResponsesClient,
	OpenAiLanguageModel as OpenAiResponsesLanguageModel,
} from "@effect/ai-openai";
import { OpenAiClient, OpenAiLanguageModel } from "@effect/ai-openai-compat";
import type {
	AssistantCaptureRendering,
	AssistantMessage,
	AssistantPreviewCapturePart,
	AssistantReasoningBlock,
	AssistantReasoningField,
} from "@ryot-io/contract/modules/assistant/schemas";
import type { AgentToolDescriptor } from "@ryot-io/contract/schema/agent-tool";
import { JsonValue } from "@ryot-io/contract/schema/json";
import type { AgentToolResult } from "@ryot-io/contract/schema/tool-result";
import { exponentialBackoffMs } from "@ryot-io/ts-utils/backoff";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import {
	Cause,
	Context,
	Duration,
	Effect,
	Layer,
	Option,
	References,
	Schema,
	Stream,
} from "effect";
import { AiError, Prompt, Response, Tool, Toolkit } from "effect/ai";
import { HttpClient } from "effect/http";

import { EgressHttpClientLive } from "#platform/http/egress-client";

import { type AssistantPromptImage, captureRendering, newestCapture } from "./context";
import { retainedPreview } from "./local-tools";
import type { AssistantProvider } from "./provider-configuration";

export type AssistantModelUsage = Extract<AssistantModelEvent, { type: "finish" }>["usage"];
export type AssistantModelTool = { readonly name: string } & Pick<
	AgentToolDescriptor,
	"input" | "description"
>;
export type AssistantModelRequest = {
	readonly prompt: Prompt.Prompt;
	readonly maxOutputTokens: number;
	readonly tools: readonly AssistantModelTool[];
	readonly provider: AssistantProvider & { readonly check: Effect.Effect<void, unknown> };
};
export type AssistantModelEvent =
	| { readonly text: string; readonly type: "text-delta" }
	| { readonly type: "finish"; readonly reason: string; readonly usage: Response.Usage }
	| {
			readonly name: string;
			readonly type: "tool-call";
			readonly modelCallId: string;
			readonly arguments: JsonValue;
	  }
	| {
			readonly name: string;
			readonly modelCallId: string;
			readonly rawArguments: string;
			readonly type: "malformed-tool-call";
	  }
	| {
			readonly id: string;
			readonly text: string;
			readonly type: "reasoning-delta";
			readonly replay?: undefined | AssistantReasoningBlock;
	  };
export class AssistantModelError extends Schema.TaggedError<
	AssistantModelError,
	{ readonly brand: unique symbol }
>()("AssistantModelError", { code: Schema.Literals(["provider-failed", "context-overflow"]) }) {}
const IDLE_TIMEOUT = "2 minutes";
const RETRIES = 4;
const overflowPattern =
	/context[ _-]?length|context window|maximum context|too many tokens|prompt is too long|input is too long/i;

class AssistantModelIdle extends Schema.TaggedError<
	AssistantModelIdle,
	{ readonly brand: unique symbol }
>()("AssistantModelIdle", {}) {}

class AssistantModelEmpty extends Schema.TaggedError<
	AssistantModelEmpty,
	{ readonly brand: unique symbol }
>()("AssistantModelEmpty", {}) {}

const providerFailureDetails = (cause: Cause.Cause<unknown>) => {
	const error = Cause.findErrorOption(cause);
	if (Option.isNone(error)) {
		return { error: Cause.pretty(cause) };
	}
	if (!AiError.isAiError(error.value)) {
		return { error: String(error.value) };
	}
	const reason = error.value.reason;
	const http = "http" in reason ? reason.http : undefined;
	return {
		reason: reason._tag,
		error: error.value.message,
		status: http?.response?.status,
		body: http?.body === undefined ? undefined : http.body.slice(0, 2_000),
	};
};

const classify = (cause: Cause.Cause<unknown>) => {
	const error = Cause.findErrorOption(cause);
	if (
		Option.isSome(error) &&
		(error.value instanceof AssistantModelIdle || error.value instanceof AssistantModelEmpty)
	) {
		return { retryable: true, overflow: false, retryAfter: undefined };
	}
	if (Option.isNone(error) || !AiError.isAiError(error.value)) {
		return { overflow: false, retryable: false, retryAfter: undefined };
	}
	const reason = error.value.reason;
	const body = "http" in reason ? (reason.http?.body ?? "") : "";
	return {
		retryable: reason.isRetryable,
		retryAfter: "retryAfter" in reason ? reason.retryAfter : undefined,
		overflow:
			reason._tag === "InvalidRequestError" &&
			overflowPattern.test(`${error.value.message} ${body}`),
	};
};

const failed = (request: AssistantModelRequest, cause: Cause.Cause<unknown>) =>
	Effect.logWarning("Assistant provider request failed", providerFailureDetails(cause)).pipe(
		Effect.annotateLogs({
			model: request.provider.model,
			source: request.provider.source,
			provider: request.provider.baseUrl,
		}),
		Effect.andThen(Effect.fail(new AssistantModelError({ code: "provider-failed" }))),
	);
/**
 * Clients fail the whole stream on tool arguments that aren't JSON, after streaming their raw text
 * (Effect-TS/effect#12107). The last unfinished call of that tool becomes a malformed call, which the
 * turn answers with an error so the model can correct it.
 */
const malformedCall = (
	error: Option.Option<unknown>,
	pending: ReadonlyMap<string, { readonly name: string; readonly rawArguments: string }>,
): undefined | AssistantModelEvent => {
	if (
		Option.isNone(error) ||
		!AiError.isAiError(error.value) ||
		error.value.reason._tag !== "ToolParameterValidationError"
	) {
		return undefined;
	}
	const name = error.value.reason.toolName;
	const call = [...pending].findLast(([, candidate]) => candidate.name === name);
	return call === undefined
		? undefined
		: {
				name,
				modelCallId: call[0],
				type: "malformed-tool-call",
				rawArguments: call[1].rawArguments,
			};
};

const retryDelay = (attempt: number, retryAfter: undefined | Duration.Duration) =>
	Duration.max(
		retryAfter ?? Duration.zero,
		Duration.millis(exponentialBackoffMs(attempt + 1, 30_000) * (0.5 + Math.random() / 2)),
	);

const languageModel = (request: AssistantModelRequest) => {
	if (request.provider.api === "openai") {
		return OpenAiResponsesLanguageModel.make({
			model: request.provider.model,
			config: {
				store: false,
				strictJsonSchema: false,
				reasoning: { summary: "auto" },
				max_output_tokens: request.maxOutputTokens,
			},
		}).pipe(
			Effect.provideServiceEffect(
				OpenAiResponsesClient.OpenAiClient,
				OpenAiResponsesClient.make({
					apiKey: request.provider.apiKey,
					apiUrl: request.provider.baseUrl,
				}),
			),
		);
	}
	return request.provider.api === "anthropic"
		? AnthropicLanguageModel.make({
				model: request.provider.model,
				config: {
					strictJsonSchema: false,
					max_tokens: request.maxOutputTokens,
					thinking: { type: "adaptive", display: "summarized" },
				},
			}).pipe(
				Effect.provideServiceEffect(
					AnthropicClient.AnthropicClient,
					AnthropicClient.make({
						apiKey: request.provider.apiKey,
						apiUrl: request.provider.baseUrl,
					}),
				),
			)
		: OpenAiLanguageModel.make({
				model: request.provider.model,
				config: { strictJsonSchema: false, max_output_tokens: request.maxOutputTokens },
			}).pipe(
				Effect.provideServiceEffect(
					OpenAiClient.OpenAiClient,
					OpenAiClient.make({ apiKey: request.provider.apiKey, apiUrl: request.provider.baseUrl }),
				),
			);
};

export class AssistantModel extends Context.Service<
	AssistantModel,
	{
		readonly stream: (
			request: AssistantModelRequest,
		) => Stream.Stream<AssistantModelEvent, AssistantModelError>;
	}
>()("@ryot-io/kernel-backend/modules/assistant/provider-model/AssistantModel") {
	static readonly make = Effect.gen(function* () {
		const http = yield* HttpClient.HttpClient;
		const attempt = (
			request: AssistantModelRequest,
			retry: number,
		): Stream.Stream<AssistantModelEvent, AssistantModelError> =>
			Stream.unwrap(
				Effect.gen(function* () {
					yield* request.provider.check.pipe(
						Effect.mapError(() => new AssistantModelError({ code: "provider-failed" })),
					);
					const model = yield* languageModel(request).pipe(
						Effect.provideService(HttpClient.HttpClient, http),
					);
					const toolkit = Toolkit.make(
						...request.tools.map((tool) =>
							Tool.dynamic(tool.name, { parameters: tool.input, description: tool.description }),
						),
					);
					let emitted = false;
					let finished = false;
					let reasoningField: AssistantReasoningField = "reasoning_content";
					const pendingCalls = new Map<string, { name: string; rawArguments: string }>();
					return model
						.streamText({
							toolkit,
							prompt: request.prompt,
							toolCallValidation: "deferred",
							disableToolCallResolution: true,
						})
						.pipe(
							Stream.provideService(References.TracerEnabled, false),
							Stream.timeoutOrElse({
								duration: IDLE_TIMEOUT,
								orElse: () => Stream.fail(new AssistantModelIdle()),
							}),
							Stream.mapEffect(
								Effect.fn(function* (part) {
									if (part.type === "text-delta") {
										emitted = true;
										return { text: part.delta, type: "text-delta" } satisfies AssistantModelEvent;
									}
									if (part.type === "tool-params-start") {
										pendingCalls.set(part.id, { name: part.name, rawArguments: "" });
									}
									if (part.type === "tool-params-delta") {
										const pending = pendingCalls.get(part.id);
										if (pending) {
											pending.rawArguments += part.delta;
										}
									}
									if (part.type === "reasoning-start" || part.type === "reasoning-end") {
										const item = part.metadata.openai;
										if (item?.itemId != null) {
											emitted = true;
											return {
												text: "",
												id: part.id,
												type: "reasoning-delta",
												replay: {
													format: "openai",
													itemId: item.itemId,
													encryptedContent: item.encryptedContent ?? null,
												},
											} satisfies AssistantModelEvent;
										}
									}
									if (part.type === "reasoning-start") {
										reasoningField =
											part.metadata["openai-compat"]?.reasoningField ?? reasoningField;
										const info = part.metadata.anthropic?.info;
										if (info?.type === "redacted_thinking") {
											emitted = true;
											return {
												text: "",
												id: part.id,
												type: "reasoning-delta",
												replay: { data: info.redactedData, format: "anthropic-redacted" },
											} satisfies AssistantModelEvent;
										}
									}
									if (part.type === "reasoning-delta") {
										emitted = true;
										const info = part.metadata.anthropic?.info;
										let replay: undefined | AssistantReasoningBlock;
										if (request.provider.api === "openai-compatible") {
											replay = { field: reasoningField, format: "openai-compatible" };
										} else if (info?.type === "thinking") {
											replay = { format: "anthropic", signature: info.signature };
										}
										return {
											id: part.id,
											text: part.delta,
											type: "reasoning-delta",
											...(replay === undefined ? {} : { replay }),
										} satisfies AssistantModelEvent;
									}
									if (part.type === "tool-call") {
										emitted = true;
										pendingCalls.delete(part.id);
										if (part.providerExecuted) {
											return yield* new AssistantModelError({ code: "provider-failed" });
										}
										const args = yield* Schema.decodeUnknownEffect(JsonValue)(part.params).pipe(
											Effect.mapError(() => new AssistantModelError({ code: "provider-failed" })),
										);
										return {
											name: part.name,
											arguments: args,
											type: "tool-call",
											modelCallId: part.id,
										} satisfies AssistantModelEvent;
									}
									if (part.type === "finish") {
										finished = true;
										return {
											type: "finish",
											usage: part.usage,
											reason: part.reason,
										} satisfies AssistantModelEvent;
									}
									return null;
								}),
							),
							Stream.filter((event) => event !== null),
							// Routers can report an upstream failure as an in-stream error the client drops.
							Stream.concat(
								Stream.suspend(() =>
									finished && emitted ? Stream.empty : Stream.fail(new AssistantModelEmpty()),
								),
							),
							Stream.catchCause((cause) => {
								if (Cause.hasInterrupts(cause)) {
									return Stream.failCause(Cause.interrupt());
								}
								const error = Cause.findErrorOption(cause);
								if (Option.isSome(error) && error.value instanceof AssistantModelError) {
									return Stream.fail(error.value);
								}
								const malformed = malformedCall(error, pendingCalls);
								if (malformed !== undefined) {
									return Stream.make<AssistantModelEvent[]>(malformed, {
										type: "finish",
										reason: "tool-calls",
										usage: new Response.Usage({ inputTokens: {}, outputTokens: {} }),
									});
								}
								const failure = classify(cause);
								if (!emitted && failure.overflow) {
									return Stream.fail(new AssistantModelError({ code: "context-overflow" }));
								}
								if (!emitted && failure.retryable && retry < RETRIES) {
									return Stream.unwrap(
										Effect.sleep(retryDelay(retry, failure.retryAfter)).pipe(
											Effect.as(attempt(request, retry + 1)),
										),
									);
								}
								return Stream.fromEffect(failed(request, cause));
							}),
						);
				}),
			);
		return { stream: (request: AssistantModelRequest) => attempt(request, 0) };
	});
	static readonly layer = Layer.effect(this, this.make);
	static readonly live = this.layer.pipe(Layer.provide(EgressHttpClientLive));
}

const modelVisibleResult = (result: AgentToolResult) => {
	if (result.truncated === false) {
		return result.value;
	}
	return result.truncated === true
		? `${result.jsonPrefix}\n[Output truncated at its producer's limit]`
		: retainedPreview(result);
};

const captureCaption = (part: AssistantPreviewCapturePart, image: AssistantCaptureRendering) => {
	const caption = `[Preview capture of plugin ${part.pluginId} at draft revision ${part.draftRevision}, ${part.layout === "phone" ? "phone" : "full"} width.`;
	if (image === "replaced") {
		return `${caption} A newer capture replaced it, so its image is no longer available.]`;
	}
	return image === "omitted" ? `${caption} Its image is not shown.]` : `${caption}]`;
};

export const promptBinding = (
	system: string,
	tools: readonly AssistantModelTool[],
	provider: Pick<AssistantProvider, "api" | "model">,
) =>
	sha256Hex(
		stableStringify({
			system,
			api: provider.api,
			model: provider.model,
			tools: tools.map(({ name, input, description }) => ({ name, input, description })),
		}),
	);

export const promptSize = (prompt: Prompt.Prompt, tools: readonly AssistantModelTool[]) => {
	const messages = prompt.content.map((message) =>
		message.role === "user"
			? Prompt.makeMessage("user", {
					options: message.options,
					content: message.content.filter((part) => part.type !== "file"),
				})
			: message,
	);
	return {
		characters: stableStringify([messages, tools]).length,
		images: prompt.content.flatMap((message) =>
			message.role === "user" ? message.content.filter((part) => part.type === "file") : [],
		).length,
	};
};

const reasoningOptions = (replay: AssistantReasoningBlock): Prompt.ReasoningPartOptions => {
	if (replay.format === "openai-compatible") {
		return { "openai-compat": { reasoningField: replay.field } };
	}
	if (replay.format === "openai") {
		return {
			openai: {
				itemId: replay.itemId,
				...(replay.encryptedContent === null ? {} : { encryptedContent: replay.encryptedContent }),
			},
		};
	}
	return {
		anthropic: {
			info:
				replay.format === "anthropic"
					? { type: "thinking", signature: replay.signature }
					: { type: "redacted_thinking", redactedData: replay.data },
		},
	};
};

const cacheControl = { anthropic: { cacheControl: { type: "ephemeral" } } } as const;
const cacheBreakpoint = (message: Prompt.Message): Prompt.Message => {
	if (message.role === "system") {
		return Prompt.makeMessage("system", { options: cacheControl, content: message.content });
	}
	if (message.role === "user") {
		return Prompt.makeMessage("user", { options: cacheControl, content: message.content });
	}
	if (message.role === "assistant") {
		return Prompt.makeMessage("assistant", { options: cacheControl, content: message.content });
	}
	return Prompt.makeMessage("tool", { options: cacheControl, content: message.content });
};

/**
 * Only the newest capture is sent as an image, when `image` carries it; every capture is captioned.
 * Tool messages can't carry images, so their captures follow the tool results as a user message.
 * Cache breakpoints mark the system message, the message before `turnStart` (the index of the newest
 * turn's first message, when the prompt has one) and the last message, for providers that cache
 * prompt prefixes.
 */
export const assistantProviderPrompt = (
	system: string,
	summary: null | string,
	messages: readonly Pick<AssistantMessage, "role" | "parts">[],
	image: null | AssistantPromptImage,
	turnStart: null | number,
): Prompt.Prompt => {
	const newest = newestCapture(messages);
	const captureContent = (
		part: AssistantPreviewCapturePart,
	): (Prompt.TextPart | Prompt.FilePart)[] => {
		const rendering = captureRendering(part.captureId, part === newest, image);
		const caption = Prompt.makePart("text", { text: captureCaption(part, rendering) });
		return rendering === "shown" && image?.data != null
			? [caption, Prompt.makePart("file", { data: image.data, mediaType: "image/jpeg" })]
			: [caption];
	};
	const calls = new Map(
		messages.flatMap((message) =>
			message.parts.flatMap((part) =>
				part.kind === "tool-call" && part.call.kind !== "capability"
					? [[part.call.id, part.call] as const]
					: [],
			),
		),
	);
	const history: Prompt.Message[] = [Prompt.makeMessage("system", { content: system })];
	if (summary !== null) {
		history.push(
			Prompt.makeMessage("user", {
				content: [
					Prompt.makePart("text", {
						text: `<conversation-summary>\n${summary}\n</conversation-summary>\nThis summarizes the earlier part of this conversation, which is no longer shown.`,
					}),
				],
			}),
		);
	}
	let toolCaptures: (Prompt.TextPart | Prompt.FilePart)[] = [];
	const closeToolResults = () => {
		if (toolCaptures.length > 0) {
			history.push(Prompt.makeMessage("user", { content: toolCaptures }));
			toolCaptures = [];
		}
	};
	let breakpoint = 0;
	for (const [index, message] of messages.entries()) {
		if (index === turnStart) {
			closeToolResults();
			breakpoint = history.length - 1;
		}
		if (message.role === "user") {
			const content = message.parts.flatMap((part): (Prompt.TextPart | Prompt.FilePart)[] => {
				if (part.kind === "text" || part.kind === "instruction") {
					return [Prompt.makePart("text", { text: part.text })];
				}
				return part.kind === "preview-capture" ? captureContent(part) : [];
			});
			if (content.length > 0) {
				closeToolResults();
				history.push(Prompt.makeMessage("user", { content }));
			}
		} else if (message.role === "assistant") {
			closeToolResults();
			const content = message.parts.flatMap(
				(part): (Prompt.TextPart | Prompt.ToolCallPart | Prompt.ReasoningPart)[] => {
					if (part.kind === "text") {
						return [Prompt.makePart("text", { text: part.text })];
					}
					if (part.kind === "reasoning" && part.replay !== null) {
						return [
							Prompt.makePart("reasoning", {
								text: part.text,
								options: reasoningOptions(part.replay.block),
							}),
						];
					}
					if (part.kind === "tool-call" && part.call.kind !== "capability") {
						return [
							Prompt.makePart("tool-call", {
								name: part.call.tool,
								providerExecuted: false,
								id: part.call.modelCallId,
								params: part.call.kind === "malformed-arguments" ? {} : part.call.arguments,
							}),
						];
					}
					return [];
				},
			);
			const previous = history.at(-1);
			if (previous?.role === "assistant") {
				history[history.length - 1] = Prompt.makeMessage("assistant", {
					content: [...previous.content, ...content],
				});
			} else if (content.length > 0) {
				history.push(Prompt.makeMessage("assistant", { content }));
			}
		} else {
			const content = message.parts.flatMap((part) => {
				if (part.kind !== "tool-result") {
					return [];
				}
				const call = calls.get(part.toolCallId);
				if (!call) {
					throw new Error("Assistant tool result is missing its persisted call");
				}
				return [
					Prompt.makePart("tool-result", {
						name: call.tool,
						isFailure: false,
						id: call.modelCallId,
						providerExecuted: false,
						result: modelVisibleResult(part.result),
					}),
				];
			});
			if (content.length > 0) {
				history.push(Prompt.makeMessage("tool", { content }));
			}
			toolCaptures.push(
				...message.parts.flatMap((part) =>
					part.kind === "preview-capture" ? captureContent(part) : [],
				),
			);
		}
	}
	closeToolResults();
	const cached = new Set([0, breakpoint, history.length - 1]);
	return Prompt.make(
		history.map((message, index) => (cached.has(index) ? cacheBreakpoint(message) : message)),
	);
};
