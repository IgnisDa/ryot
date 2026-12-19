import type { FormPreset, FormRule } from "@ryot-io/contract/modules/applications/schemas";
import type { TrackerField } from "@ryot-io/contract/modules/applications/trackers";

import { isStructuredKind } from "./draft";
import { type AnswerDraft, answerDraft, buildAnswers } from "./records-answers";

export const DEFAULT_FORM_ID = "default";
export const FORM_PRESET_LIMIT = 8;

export type FormIssue = "name" | "initial" | "condition" | "duplicate";
export type RuleDraft = Omit<FormRule, "initial"> & { readonly initial: AnswerDraft };
export type PresetDraft = {
	readonly id: string;
	readonly name: string;
	readonly rules: readonly RuleDraft[];
};

const CONDITION_KINDS: ReadonlySet<TrackerField["kind"]> = new Set(["choice", "boolean"]);

const blankRule = (field: TrackerField): RuleDraft => ({
	when: null,
	hidden: false,
	required: false,
	fieldId: field.id,
	initial: answerDraft(field, undefined),
});

const presetDraft = (fields: readonly TrackerField[], preset: FormPreset): PresetDraft => {
	const active = fields.filter((field) => !field.retired);
	const byId = new Map(active.map((field) => [field.id, field]));
	const rules: RuleDraft[] = [];
	for (const rule of preset.rules) {
		const field = byId.get(rule.fieldId);
		if (field !== undefined && !rules.some(({ fieldId }) => fieldId === field.id)) {
			const initial = isStructuredKind(field.kind) ? undefined : (rule.initial ?? undefined);
			rules.push({ ...rule, initial: answerDraft(field, initial) });
		}
	}
	return {
		id: preset.id,
		name: preset.name,
		rules: [
			...rules,
			...active.flatMap((field) =>
				rules.some(({ fieldId }) => fieldId === field.id) ? [] : [blankRule(field)],
			),
		],
	};
};

export const newPreset = (fields: readonly TrackerField[], id: string): PresetDraft =>
	presetDraft(fields, { id, name: "", rules: [] });

export const formDrafts = (
	fields: readonly TrackerField[],
	saved: readonly FormPreset[],
): readonly PresetDraft[] => [
	presetDraft(
		fields,
		saved.find(({ id }) => id === DEFAULT_FORM_ID) ?? { name: "", rules: [], id: DEFAULT_FORM_ID },
	),
	...saved.flatMap((preset) =>
		preset.id === DEFAULT_FORM_ID ? [] : [presetDraft(fields, preset)],
	),
];

export const conditionSources = (
	fields: readonly TrackerField[],
	rules: readonly RuleDraft[],
	fieldId: string,
): readonly TrackerField[] => {
	const index = rules.findIndex((rule) => rule.fieldId === fieldId);
	return rules.slice(0, Math.max(index, 0)).flatMap((rule) => {
		const field = fields.find(({ id }) => id === rule.fieldId);
		return field !== undefined && !rule.hidden && CONDITION_KINDS.has(field.kind) ? [field] : [];
	});
};

export const conditionValues = (field: TrackerField): readonly (string | boolean)[] =>
	field.kind === "boolean"
		? [true, false]
		: field.options.filter((option) => !option.retired).map((option) => option.id);

const initialAnswers = (fields: readonly TrackerField[], rules: readonly RuleDraft[]) =>
	buildAnswers(fields, {}, Object.fromEntries(rules.map((rule) => [rule.fieldId, rule.initial])));

const normalizedName = (name: string) => name.trim().toLocaleLowerCase();

export const presetIssues = (
	fields: readonly TrackerField[],
	presets: readonly PresetDraft[],
	preset: PresetDraft,
): ReadonlyMap<string, FormIssue> => {
	const issues = new Map<string, FormIssue>();
	if (preset.id !== DEFAULT_FORM_ID) {
		const name = normalizedName(preset.name);
		if (name === "") {
			issues.set("name", "name");
		} else if (
			presets.some(
				(other) =>
					other.id !== preset.id &&
					other.id !== DEFAULT_FORM_ID &&
					normalizedName(other.name) === name,
			)
		) {
			issues.set("name", "duplicate");
		}
	}
	const { problems } = initialAnswers(fields, preset.rules);
	for (const rule of preset.rules) {
		if (problems.has(rule.fieldId)) {
			issues.set(rule.fieldId, "initial");
		}
		const { when } = rule;
		if (when === null) {
			continue;
		}
		const source = conditionSources(fields, preset.rules, rule.fieldId).find(
			({ id }) => id === when.fieldId,
		);
		if (source === undefined || !conditionValues(source).some((value) => value === when.value)) {
			issues.set(rule.fieldId, "condition");
		}
	}
	return issues;
};

const isPlain = (fields: readonly TrackerField[], preset: PresetDraft) =>
	JSON.stringify(preset) === JSON.stringify(newPreset(fields, preset.id));

export const formPayload = (
	fields: readonly TrackerField[],
	presets: readonly PresetDraft[],
): readonly FormPreset[] =>
	presets.flatMap((preset) => {
		if (preset.id === DEFAULT_FORM_ID && isPlain(fields, preset)) {
			return [];
		}
		const { answers } = initialAnswers(fields, preset.rules);
		const structured = new Set(
			fields.flatMap((field) => (isStructuredKind(field.kind) ? [field.id] : [])),
		);
		return [
			{
				id: preset.id,
				name: preset.id === DEFAULT_FORM_ID ? "" : preset.name.trim(),
				rules: preset.rules.map((rule) => ({
					when: rule.when,
					hidden: rule.hidden,
					fieldId: rule.fieldId,
					required: rule.required && !rule.hidden,
					initial: structured.has(rule.fieldId) ? null : (answers[rule.fieldId] ?? null),
				})),
			},
		];
	});
