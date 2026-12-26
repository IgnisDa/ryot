import type {
	AssistantToolName,
	AssistantTurnFailure,
} from "@ryot-io/contract/modules/assistant/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Message } from "@ryot-io/i18n/message";
import { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type {
	AssistantTranscriptStep,
	AssistantTranscriptTurn,
} from "@ryot-io/ryotql-recipes/assistant";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";

export const ASSISTANT_NAME = Text("Ryo");

export const conversationTitle = (t: (message: Message) => Text, title: string) =>
	title === ""
		? t(kernelMessage("client.assistant.thread.default-title"))
		: formatDisplayText(t, title);

const toolDetailKeys = {
	todo: null,
	execute: null,
	question: null,
	search: "query",
	plugin_try: null,
	plugin_edit: null,
	read_docs: "topic",
	plugin_write: null,
	plugin_read: "path",
	plugin_export: null,
	plugin_capture: null,
	plugin_create: "name",
	plugin_activate: null,
	read_result: "pattern",
} as const satisfies Record<AssistantToolName, null | string>;

type PluginToolName = Extract<AssistantToolName, `plugin_${string}`>;

const isPluginTool = (tool: AssistantToolName): tool is PluginToolName =>
	tool.startsWith("plugin_");

export const stepTitle = (step: AssistantTranscriptStep): Message => {
	if (step.kind === "reasoning") {
		return kernelMessage("client.assistant.step.reasoning");
	}
	const { tool } = step;
	if (isPluginTool(tool)) {
		if (step.status === "running") {
			return kernelMessage("client.assistant.step.plugin-running", { tool });
		}
		return tool === "plugin_activate" && step.status === "done" && step.resultStatus !== "active"
			? kernelMessage("client.assistant.step.plugin-checked")
			: kernelMessage("client.assistant.step.plugin-done", { tool });
	}
	return step.status === "running"
		? kernelMessage("client.assistant.step.running", { tool })
		: kernelMessage("client.assistant.step.done", { tool });
};

export const stepDetail = (step: AssistantTranscriptStep): string | undefined => {
	if (step.kind === "reasoning") {
		return undefined;
	}
	const key = toolDetailKeys[step.tool];
	const value = key !== null && isObjectRecord(step.arguments) ? step.arguments[key] : undefined;
	if (typeof value === "string" && value.trim() !== "") {
		return value;
	}
	if (step.tool === "search" && isObjectRecord(step.arguments)) {
		const namespace = step.arguments["namespace"];
		return typeof namespace === "string" ? namespace : undefined;
	}
	return undefined;
};

export const catalogSourceName =
	(catalog: PluginClientCatalog, t: (message: Message) => Text) => (packageId: string) => {
		const entry = catalog.find((candidate) => candidate.packageId === packageId);
		return entry === undefined ? packageId : t(entry.name);
	};

export const workedFor = (
	turn: Pick<AssistantTranscriptTurn, "createdAt" | "completedAt">,
): null | Message => {
	if (turn.completedAt === null) {
		return null;
	}
	const seconds = Math.max(
		1,
		Math.round((Date.parse(turn.completedAt) - Date.parse(turn.createdAt)) / 1000),
	);
	return seconds < 60
		? kernelMessage("client.assistant.turn.worked-seconds", { count: seconds })
		: kernelMessage("client.assistant.turn.worked-minutes", { count: Math.round(seconds / 60) });
};

const retryMessage = kernelMessage("client.assistant.turn.failure.retry", { name: ASSISTANT_NAME });

const turnFailureMessages: Record<AssistantTurnFailure["code"], Message> = {
	"tool-failed": retryMessage,
	"provider-failed": retryMessage,
	"execution-failed": retryMessage,
	"request-limit": kernelMessage("client.assistant.turn.failure.request-limit"),
	"provider-unavailable": kernelMessage("client.assistant.turn.failure.provider-unavailable", {
		name: ASSISTANT_NAME,
	}),
};

export const turnFailureMessage = (failure: null | AssistantTurnFailure) =>
	failure === null ? retryMessage : turnFailureMessages[failure.code];

/** What to ask first: questions about the person's data, or how to begin while there is none. */
export const assistantStarters = (
	catalog: PluginClientCatalog,
	hasActivity: boolean,
): readonly Message[] => [
	...(hasActivity
		? catalog.flatMap((entry) => (entry.isHidden ? [] : (entry.assistantStarters ?? [])))
		: [
				kernelMessage("client.assistant.starter.import"),
				kernelMessage("client.assistant.starter.explore"),
			]),
	kernelMessage("client.assistant.starter.build-plugin"),
];
