import type {
	AssistantCaptureRendering,
	AssistantMessage,
	AssistantProviderApi,
	AssistantReasoningBlock,
	AssistantReasoningReplay,
} from "@ryot-io/contract/modules/assistant/schemas";

type PromptSize = { readonly images: number; readonly characters: number };
type PromptMeasurement = { readonly tokens: number; readonly characters: number };

type ContextMessage = { readonly turnId: string } & Pick<
	AssistantMessage,
	"role" | "parts" | "sequence"
>;

const DEFAULT_CHARACTERS_PER_TOKEN = 3.5;
const RESERVE_SHARE = 0.15;
const RESERVE_MIN = 16_000;
export const ASSISTANT_COMPACTION_KEEP_TOKENS = 15_000;
const ASSISTANT_IMAGE_TOKENS = 1_600;

export const estimateTokens = (characters: number, measurement: null | PromptMeasurement) =>
	Math.ceil(
		measurement === null || measurement.characters === 0
			? characters / DEFAULT_CHARACTERS_PER_TOKEN
			: (characters * measurement.tokens) / measurement.characters,
	);

export const estimatePromptTokens = (size: PromptSize, measurement: null | PromptMeasurement) =>
	estimateTokens(size.characters, measurement) + size.images * ASSISTANT_IMAGE_TOKENS;

export const measuredTextTokens = (inputTokens: number, images: number) => {
	const tokens = inputTokens - images * ASSISTANT_IMAGE_TOKENS;
	return tokens > 0 ? tokens : null;
};

export const newestCapture = (messages: readonly Pick<AssistantMessage, "parts">[]) =>
	messages.flatMap((message) => message.parts).findLast((part) => part.kind === "preview-capture");

export const compactionThreshold = (contextWindow: number) =>
	contextWindow - Math.max(Math.round(contextWindow * RESERVE_SHARE), RESERVE_MIN);

const latestCompaction = (messages: readonly ContextMessage[]) => {
	for (const message of messages.toReversed()) {
		for (const part of message.parts) {
			if (part.kind === "compaction") {
				return part;
			}
		}
	}
	return null;
};

const replayFormats: Record<
	AssistantProviderApi,
	ReadonlySet<AssistantReasoningBlock["format"]>
> = {
	openai: new Set(["openai"]),
	"openai-compatible": new Set(["openai-compatible"]),
	anthropic: new Set(["anthropic", "anthropic-redacted"]),
};

/**
 * The model-visible history: the latest compaction summary and every message after the span it
 * summarized. `compactedAt` is the sequence of that compaction, or -1.
 */
export const activeHistory = <M extends ContextMessage>(messages: readonly M[]) => {
	const compaction = latestCompaction(messages);
	let compactedAt = -1;
	const kept = messages.filter((message) => {
		if (message.parts.some((part) => part.kind === "compaction")) {
			compactedAt = message.sequence;
			return false;
		}
		return compaction === null || message.sequence > compaction.throughSequence;
	});
	return { compactedAt, messages: kept, summary: compaction?.summary ?? null };
};

export type AssistantPromptImage = { readonly captureId: string; readonly data: null | Uint8Array };

export const captureRendering = (
	captureId: string,
	newest: boolean,
	image: null | AssistantPromptImage,
): AssistantCaptureRendering => {
	if (!newest || image?.captureId !== captureId) {
		return "omitted";
	}
	return image.data === null ? "replaced" : "shown";
};

const newestCaptureEntry = (messages: readonly ContextMessage[]) => {
	for (const message of messages.toReversed()) {
		const part = message.parts.findLast((candidate) => candidate.kind === "preview-capture");
		if (part !== undefined) {
			return { part, sequence: message.sequence };
		}
	}
	return null;
};

export const newestCaptureState = (
	messages: readonly ContextMessage[],
	image: null | AssistantPromptImage,
): AssistantReasoningReplay["capture"] => {
	const newest = newestCaptureEntry(messages);
	return newest === null
		? null
		: {
				sequence: newest.sequence,
				rendering: captureRendering(newest.part.captureId, true, image),
			};
};

export type AssistantReplayContext = {
	readonly turnId: string;
	readonly binding: string;
	readonly api: AssistantProviderApi;
	readonly image: null | AssistantPromptImage;
};

/**
 * Keeps only reasoning the provider accepts back: of its own format, produced against the same
 * system prompt, tools and model (`binding`), after the latest compaction, and while every capture
 * before it renders as it did then. OpenAI and OpenAI-compatible providers replay only the current turn's.
 */
export const replayableHistory = <M extends ContextMessage>(
	history: { readonly compactedAt: number; readonly messages: readonly M[] },
	context: AssistantReplayContext,
) => {
	const newest = newestCaptureState(history.messages, context.image);
	const formats = replayFormats[context.api];
	return history.messages.flatMap((message) => {
		const replayable =
			message.sequence > history.compactedAt &&
			(context.api === "anthropic" || message.turnId === context.turnId);
		const parts = message.parts.filter((part) => {
			if (part.kind !== "reasoning") {
				return true;
			}
			const { replay } = part;
			if (!replayable || replay === null || replay.binding !== context.binding) {
				return false;
			}
			const rendering =
				replay.capture?.sequence === newest?.sequence ? newest?.rendering : "omitted";
			return (
				formats.has(replay.block.format) &&
				(replay.capture === null || replay.capture.rendering === rendering)
			);
		});
		if (parts.length === message.parts.length) {
			return [message];
		}
		return parts.length === 0 ? [] : [{ ...message, parts }];
	});
};

export const withoutReasoning = <M extends Pick<AssistantMessage, "parts">>(
	messages: readonly M[],
) =>
	messages.flatMap((message) => {
		const parts = message.parts.filter((part) => part.kind !== "reasoning");
		if (parts.length === message.parts.length) {
			return [message];
		}
		return parts.length === 0 ? [] : [{ ...message, parts }];
	});

/** Tool calls and their results stay in one group, so a split never orphans either side. */
export const messageGroups = <M extends Pick<AssistantMessage, "parts">>(
	messages: readonly M[],
) => {
	const groups: M[][] = [];
	const pending = new Set<string>();
	for (const message of messages) {
		if (pending.size === 0) {
			groups.push([]);
		}
		groups.at(-1)?.push(message);
		for (const part of message.parts) {
			if (part.kind === "tool-call") {
				pending.add(part.call.id);
			}
			if (part.kind === "tool-result") {
				pending.delete(part.toolCallId);
			}
		}
	}
	return groups;
};

export const compactionSplit = <M extends ContextMessage>(
	messages: readonly M[],
	tokens: (messages: readonly M[]) => number,
	keepTokens: number,
) => {
	const groups = messageGroups(messages);
	let kept = 0;
	let size = 0;
	for (const group of groups.toReversed()) {
		const groupTokens = tokens(group);
		if (size + groupTokens > keepTokens) {
			break;
		}
		size += groupTokens;
		kept += 1;
	}
	const older = groups.slice(0, groups.length - Math.max(kept, 1));
	return older.length === 0 ? null : older;
};
