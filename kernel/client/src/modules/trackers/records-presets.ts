import type { FormPreset, FormRule } from "@ryot-io/contract/modules/applications/schemas";
import type { TrackerAnswers, TrackerField } from "@ryot-io/contract/modules/applications/trackers";

import {
	type AnswerDraft,
	answerDraft,
	buildAnswers,
	isAnswerList,
	isStructuredAnswer,
} from "./records-answers";

export type PresetChoice = null | string | undefined;

export type FormQuestion = {
	readonly required: boolean;
	readonly field: TrackerField;
	readonly when: FormRule["when"];
	readonly initial: undefined | AnswerDraft;
};

type Answer = TrackerAnswers[string];

export const DEFAULT_PRESET_ID = "default";

export const entryPresets = (
	forms:
		| undefined
		| ReadonlyArray<{
				readonly key: string;
				readonly scope: string;
				readonly presets: readonly FormPreset[];
		  }>,
	trackerId: string,
): readonly FormPreset[] =>
	forms?.find((form) => form.key === `t:${trackerId}` && form.scope === "entry")?.presets ?? [];

export const orderedPresets = (presets: readonly FormPreset[]) => [
	...presets.filter((preset) => preset.id === DEFAULT_PRESET_ID),
	...presets.filter((preset) => preset.id !== DEFAULT_PRESET_ID),
];

export const choosePreset = (presets: readonly FormPreset[], choice: PresetChoice) => {
	if (choice === null) {
		return null;
	}
	return (
		presets.find((preset) => preset.id === choice) ??
		presets.find((preset) => preset.id === DEFAULT_PRESET_ID) ??
		null
	);
};

const activeOption = (field: TrackerField, id: string) =>
	field.options.some((option) => option.id === id && !option.retired);

const kindMatches = (field: TrackerField, value: Answer) => {
	if (isStructuredAnswer(value)) {
		return value.kind === field.kind;
	}
	if (field.kind === "boolean") {
		return typeof value === "boolean";
	}
	if (field.kind === "number" || field.kind === "rating") {
		return typeof value === "number";
	}
	if (field.kind === "multiple") {
		return isAnswerList(value) && value.every((id) => activeOption(field, id));
	}
	return typeof value === "string" && (field.kind !== "choice" || activeOption(field, value));
};

const validInitial = (field: TrackerField, value: Answer) => {
	if (!kindMatches(field, value)) {
		return false;
	}
	const built = buildAnswers([field], {}, { [field.id]: answerDraft(field, value) });
	return built.problems.size === 0 && Object.hasOwn(built.answers, field.id);
};

const validCondition = (parent: TrackerField, value: Answer) =>
	(parent.kind === "boolean" && typeof value === "boolean") ||
	(parent.kind === "choice" && typeof value === "string" && activeOption(parent, value));

const openQuestion = (field: TrackerField): FormQuestion => ({
	field,
	when: null,
	required: false,
	initial: undefined,
});

export const resolveQuestions = (
	fields: readonly TrackerField[],
	preset: null | FormPreset,
): readonly FormQuestion[] => {
	const active = fields.filter((field) => !field.retired);
	if (preset === null) {
		return active.map(openQuestion);
	}
	const byId = new Map(active.map((field) => [field.id, field]));
	const ruled = new Set<string>();
	const questions: FormQuestion[] = [];
	for (const rule of preset.rules) {
		const field = byId.get(rule.fieldId);
		if (field === undefined || ruled.has(field.id)) {
			continue;
		}
		ruled.add(field.id);
		if (rule.hidden) {
			continue;
		}
		const { when } = rule;
		const parent =
			when === null ? undefined : questions.find((question) => question.field.id === when.fieldId);
		questions.push({
			field,
			required: rule.required,
			when:
				parent !== undefined && when !== null && validCondition(parent.field, when.value)
					? when
					: null,
			initial:
				rule.initial !== null && validInitial(field, rule.initial)
					? answerDraft(field, rule.initial)
					: undefined,
		});
	}
	return [...questions, ...active.filter((field) => !ruled.has(field.id)).map(openQuestion)];
};

export const presetAnswers = (
	questions: readonly FormQuestion[],
	original: TrackerAnswers,
	edited: Readonly<Record<string, AnswerDraft>>,
) => {
	const drafts: Record<string, AnswerDraft> = {};
	const submitted: Record<string, AnswerDraft> = {};
	const shown: FormQuestion[] = [];
	for (const question of questions) {
		const { when, field } = question;
		if (
			when !== null &&
			(!Object.hasOwn(drafts, when.fieldId) || drafts[when.fieldId] !== when.value)
		) {
			continue;
		}
		shown.push(question);
		if (Object.hasOwn(edited, field.id)) {
			submitted[field.id] = edited[field.id];
		} else if (question.initial !== undefined) {
			submitted[field.id] = question.initial;
		}
		drafts[field.id] = Object.hasOwn(submitted, field.id)
			? submitted[field.id]
			: answerDraft(field, original[field.id]);
	}
	const built = buildAnswers(
		shown.map((question) => question.field),
		original,
		submitted,
	);
	const problems = new Map(built.problems);
	for (const question of shown) {
		const id = question.field.id;
		if (question.required && !problems.has(id) && !Object.hasOwn(built.answers, id)) {
			problems.set(id, "required");
		}
	}
	return { shown, drafts, problems, answers: built.answers };
};
