import type {
	TrackerAnswers,
	TrackerDefinition,
	TrackerField,
	TrackerLinks,
	TrackerLocation,
	TrackerPhotos,
	TrackerRatings,
} from "@ryot-io/contract/modules/applications/trackers";
import type { Formatters } from "@ryot-io/i18n/formatters";
import type { Message } from "@ryot-io/i18n/message";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";

export type RatingRow = TrackerRatings["rows"][number];
export type AnswerProblem = "date" | "text" | "number" | "rating" | "ratings" | "required";
export type AnswerDraft = string | boolean | undefined | StructuredAnswer | readonly string[];
type Answer = TrackerAnswers[string];
type AnswerDrafts = Readonly<Record<string, AnswerDraft>>;
type StructuredAnswer = TrackerLinks | TrackerPhotos | TrackerRatings | TrackerLocation;

const TEXT_LIMIT = 4096;
export const RATING_ROW_LIMIT = 32;
export const RATING_NAME_LIMIT = 120;
export const RATING_MAXIMUM = 5;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

const structuredKinds: ReadonlySet<TrackerField["kind"]> = new Set([
	"links",
	"photos",
	"ratings",
	"location",
]);

export const isStructuredField = (field: TrackerField) => structuredKinds.has(field.kind);

export const isStructuredAnswer = (value: Answer | AnswerDraft): value is StructuredAnswer =>
	typeof value === "object" && !Array.isArray(value);

export const isAnswerList = (value: Answer | AnswerDraft): value is readonly string[] =>
	Array.isArray(value);

const isDate = (value: string) =>
	datePattern.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);

export const answerDraft = (field: TrackerField, value: Answer | undefined): AnswerDraft => {
	if (isStructuredField(field)) {
		if (isStructuredAnswer(value) && value.kind === field.kind) {
			return value;
		}
		return field.kind === "ratings" ? { rows: [], kind: "ratings" } : undefined;
	}
	if (field.kind === "boolean") {
		return typeof value === "boolean" ? value : undefined;
	}
	if (field.kind === "choice") {
		return typeof value === "string" ? value : undefined;
	}
	if (field.kind === "multiple") {
		return value !== undefined && isAnswerList(value) ? value : [];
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

const blankRow = (row: RatingRow) =>
	row.name.trim() === "" && row.rating === null && row.again === null && !row.favorite;

const readRatings = (
	draft: TrackerRatings,
): { readonly problem: AnswerProblem } | { readonly value: Answer | undefined } => {
	const rows = draft.rows.flatMap((row) =>
		blankRow(row) ? [] : [{ ...row, name: row.name.trim() }],
	);
	if (rows.length === 0) {
		return { value: undefined };
	}
	const valid =
		rows.length <= RATING_ROW_LIMIT &&
		rows.every(
			(row) =>
				row.name !== "" &&
				row.name.length <= RATING_NAME_LIMIT &&
				(row.rating === null ||
					(Number.isInteger(row.rating) && row.rating >= 1 && row.rating <= RATING_MAXIMUM)),
		);
	return valid ? { value: { rows, kind: "ratings" } } : { problem: "ratings" };
};

const readAnswer = (
	field: TrackerField,
	draft: AnswerDraft,
): { readonly problem: AnswerProblem } | { readonly value: Answer | undefined } => {
	if (isStructuredAnswer(draft)) {
		return draft.kind === "ratings" ? readRatings(draft) : { value: draft };
	}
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
	required: () => kernelMessage("client.records.answer.required"),
	number: () => kernelMessage("client.records.answer.number-invalid"),
	ratings: () => kernelMessage("client.records.answer.ratings-invalid"),
	text: () => kernelMessage("client.records.text-too-long", { limit: TEXT_LIMIT }),
	rating: (field) =>
		kernelMessage("client.records.answer.rating-invalid", { maximum: field.maximum ?? 0 }),
};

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

export const offeredOptions = (field: TrackerField, draft: AnswerDraft) =>
	field.options.filter(
		(option) =>
			!option.retired ||
			option.id === draft ||
			(draft !== undefined && isAnswerList(draft) && draft.includes(option.id)),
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
	photos: ({ t, value }) =>
		isStructuredAnswer(value) && value.kind === "photos"
			? t(kernelMessage("client.records.answer.photos", { count: value.ids.length }))
			: null,
	links: ({ value, formatters }) =>
		isStructuredAnswer(value) && value.kind === "links"
			? formatters.list({ type: "conjunction" }).format(value.entries.map((entry) => entry.title))
			: null,
	date: ({ value, formatters }) =>
		typeof value === "string" && isDate(value)
			? formatters
					.dateTime({ timeZone: "UTC", dateStyle: "medium" })
					.format(new Date(`${value}T00:00:00Z`))
			: null,
	location: ({ t, value }) =>
		isStructuredAnswer(value) && value.kind === "location"
			? t(
					kernelMessage("client.records.answer.location", {
						latitude: value.latitude,
						longitude: value.longitude,
					}),
				)
			: null,
	multiple: ({ value, field, formatters }) => {
		if (!isAnswerList(value)) {
			return null;
		}
		const names = value.flatMap((id) => optionName(field, id) ?? []);
		return names.length === 0 ? null : formatters.list({ type: "conjunction" }).format(names);
	},
	ratings: ({ t, value, formatters }) =>
		isStructuredAnswer(value) && value.kind === "ratings"
			? formatters.list({ type: "conjunction" }).format(
					value.rows.map((row) => {
						const details = [
							...(row.rating === null
								? []
								: [
										t(
											kernelMessage("client.records.answer.rating", {
												value: row.rating,
												maximum: RATING_MAXIMUM,
											}),
										),
									]),
							...(row.again === null
								? []
								: [
										t(
											kernelMessage(
												row.again
													? "client.records.answer.ratings.again"
													: "client.records.answer.ratings.not-again",
											),
										),
									]),
							...(row.favorite ? [t(kernelMessage("client.records.answer.ratings.favorite"))] : []),
						];
						return details.length === 0
							? row.name
							: t(
									kernelMessage("client.records.answer.ratings.row", {
										name: row.name,
										details: formatters.list({ type: "unit" }).format(details),
									}),
								);
					}),
				)
			: null,
};

export const ratingNamesFromText = (text: string): readonly string[] => {
	const lines = text.split(/\r?\n/);
	const parts = lines.filter((line) => line.trim() !== "").length > 1 ? lines : text.split(/[,;]/);
	return parts
		.map((part) =>
			part
				.replace(/^\s*(?:[-*•]|\d+[.)])\s*/u, "")
				.trim()
				.slice(0, RATING_NAME_LIMIT),
		)
		.filter((name) => name !== "")
		.slice(0, RATING_ROW_LIMIT);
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
