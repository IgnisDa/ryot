import type {
	TrackerAnswers,
	TrackerDefinition,
	TrackerField,
} from "@ryot-io/contract/modules/applications/trackers";
import type { Formatters } from "@ryot-io/i18n/formatters";
import type { Message } from "@ryot-io/i18n/message";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";

export type AnswerDraft = string | boolean | undefined | readonly string[];
type Answer = TrackerAnswers[string];
type AnswerDrafts = Readonly<Record<string, AnswerDraft>>;
type AnswerProblem = "date" | "text" | "number" | "rating";

const TEXT_LIMIT = 4096;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

const isDate = (value: string) =>
	datePattern.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);

export const answerDraft = (field: TrackerField, value: Answer | undefined): AnswerDraft => {
	if (field.kind === "boolean") {
		return typeof value === "boolean" ? value : undefined;
	}
	if (field.kind === "choice") {
		return typeof value === "string" ? value : undefined;
	}
	if (field.kind === "multiple") {
		return typeof value === "object" ? value : [];
	}
	if (typeof value === "number") {
		return String(value);
	}
	return typeof value === "string" ? value : "";
};

const readNumber = (text: string, valid: (value: number) => boolean) => {
	const value = Number(text);
	return valid(value) ? value : null;
};

const readAnswer = (
	field: TrackerField,
	draft: AnswerDraft,
): { readonly problem: AnswerProblem } | { readonly value: Answer | undefined } => {
	if (typeof draft === "boolean" || typeof draft === "object") {
		return { value: typeof draft === "object" && draft.length === 0 ? undefined : draft };
	}
	const text = draft?.trim() ?? "";
	if (text === "") {
		return { value: undefined };
	}
	if (field.kind === "number") {
		const value = readNumber(text, Number.isFinite);
		return value === null ? { problem: "number" } : { value };
	}
	if (field.kind === "rating") {
		const value = readNumber(
			text,
			(number) => Number.isInteger(number) && number >= 1 && number <= (field.maximum ?? 0),
		);
		return value === null ? { problem: "rating" } : { value };
	}
	if (field.kind === "date" && !isDate(text)) {
		return { problem: "date" };
	}
	if (field.kind === "text" && text.length > TEXT_LIMIT) {
		return { problem: "text" };
	}
	return { value: text };
};

export const answerProblems: Readonly<Record<AnswerProblem, (field: TrackerField) => Message>> = {
	date: () => kernelMessage("client.records.answer.date-invalid"),
	number: () => kernelMessage("client.records.answer.number-invalid"),
	text: () => kernelMessage("client.records.text-too-long", { limit: TEXT_LIMIT }),
	rating: (field) =>
		kernelMessage("client.records.answer.rating-invalid", { maximum: field.maximum ?? 0 }),
};

/** Applies only the edited drafts, so answers the person did not touch keep their stored values. */
export const buildAnswers = (
	fields: readonly TrackerField[],
	original: TrackerAnswers,
	edited: AnswerDrafts,
): { readonly answers: TrackerAnswers; readonly problems: ReadonlyMap<string, AnswerProblem> } => {
	const answers: Record<string, Answer> = { ...original };
	const problems = new Map<string, AnswerProblem>();
	for (const field of fields) {
		if (field.retired || !Object.hasOwn(edited, field.id)) {
			continue;
		}
		const result = readAnswer(field, edited[field.id]);
		if ("problem" in result) {
			problems.set(field.id, result.problem);
		} else if (result.value === undefined) {
			delete answers[field.id];
		} else {
			answers[field.id] = result.value;
		}
	}
	return { answers, problems };
};

/** Active options plus any retired option the answer still holds. */
export const offeredOptions = (field: TrackerField, draft: AnswerDraft) =>
	field.options.filter(
		(option) =>
			!option.retired ||
			option.id === draft ||
			(typeof draft === "object" && draft.includes(option.id)),
	);

const optionName = (field: TrackerField, id: string) =>
	field.options.find((option) => option.id === id)?.name;

type AnswerFormat = (context: {
	readonly value: Answer;
	readonly field: TrackerField;
	readonly formatters: Formatters;
	readonly t: (message: Message) => Text;
}) => null | string;

const answerFormats: Readonly<Record<TrackerField["kind"], AnswerFormat>> = {
	text: ({ value }) => (typeof value === "string" ? value : null),
	choice: ({ field, value }) =>
		typeof value === "string" ? (optionName(field, value) ?? null) : null,
	number: ({ value, formatters }) =>
		typeof value === "number" ? formatters.number().format(value) : null,
	boolean: ({ t, value }) =>
		typeof value === "boolean"
			? t(kernelMessage(value ? "common.value.yes" : "common.value.no"))
			: null,
	rating: ({ t, field, value }) =>
		typeof value === "number"
			? t(kernelMessage("client.records.answer.rating", { value, maximum: field.maximum ?? 0 }))
			: null,
	date: ({ value, formatters }) =>
		typeof value === "string" && isDate(value)
			? formatters
					.dateTime({ timeZone: "UTC", dateStyle: "medium" })
					.format(new Date(`${value}T00:00:00Z`))
			: null,
	multiple: ({ value, field, formatters }) => {
		if (typeof value !== "object") {
			return null;
		}
		const names = value.flatMap((id) => optionName(field, id) ?? []);
		return names.length === 0 ? null : formatters.list({ type: "conjunction" }).format(names);
	},
};

export const formatAnswer = (
	t: (message: Message) => Text,
	formatters: Formatters,
	field: TrackerField,
	value: Answer | undefined,
): null | string => {
	if (value === undefined) {
		return null;
	}
	return answerFormats[field.kind]({ t, field, value, formatters });
};

/** Labelled answers in field order, including retired fields that still hold an answer. */
export const answerSummary = (
	t: (message: Message) => Text,
	formatters: Formatters,
	definition: TrackerDefinition,
	answers: TrackerAnswers,
) =>
	definition.fields.flatMap((field) => {
		const value = formatAnswer(t, formatters, field, answers[field.id]);
		return value === null ? [] : [{ value, id: field.id, name: field.name }];
	});
