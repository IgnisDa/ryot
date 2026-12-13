import type { FormPreset } from "@ryot-io/contract/modules/applications/schemas";
import type { TrackerAnswers, TrackerField } from "@ryot-io/contract/modules/applications/trackers";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { SegmentedControl } from "@ryot-io/plugin-ui-sdk";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";

import {
	type AnswerDraft,
	answerDraft,
	type AnswerProblem,
	answerProblems,
} from "./records-answers";
import { AnswerControl } from "./records-fields";
import {
	choosePreset,
	DEFAULT_PRESET_ID,
	type FormQuestion,
	orderedPresets,
	presetAnswers,
	type PresetChoice,
	resolveQuestions,
} from "./records-presets";

const FULL_FORM = "";

const pickerOption = (value: string, label: Text) => ({ value, label, content: label });

export type PresetFieldsValue = {
	readonly valid: boolean;
	readonly presetId?: string;
	readonly answers: TrackerAnswers;
};

export function PresetPicker(props: {
	readonly preset: null | FormPreset;
	readonly presets: readonly FormPreset[];
	readonly onChange: (choice: null | string) => void;
}) {
	const t = useT();
	const options = [
		...orderedPresets(props.presets).map((preset) =>
			pickerOption(
				preset.id,
				preset.id === DEFAULT_PRESET_ID
					? t(kernelMessage("client.records.form.default"))
					: formatDisplayText(t, preset.name),
			),
		),
		pickerOption(FULL_FORM, t(kernelMessage("client.records.form.full"))),
	];
	return (
		<div className="-mx-1 overflow-x-auto px-1 py-0.5">
			<SegmentedControl
				options={options}
				value={props.preset?.id ?? FULL_FORM}
				label={t(kernelMessage("client.records.form.label"))}
				onChange={(value) => props.onChange(value === FULL_FORM ? null : value)}
			/>
		</div>
	);
}

export function QuestionList(props: {
	readonly sample?: boolean;
	readonly showErrors: boolean;
	readonly shown: readonly FormQuestion[];
	readonly notes?: Readonly<Record<string, ReactNode>>;
	readonly problems: ReadonlyMap<string, AnswerProblem>;
	readonly drafts: Readonly<Record<string, AnswerDraft>>;
	readonly onAnswer: (field: TrackerField, draft: AnswerDraft) => void;
	readonly onUnsettledChange?: (field: TrackerField, unsettled: boolean) => void;
	readonly hint?: undefined | { readonly fieldId: string; readonly content: ReactNode };
}) {
	const t = useT();
	const { hint } = props;
	const hintShown =
		hint !== undefined && props.shown.some(({ field }) => field.id === hint.fieldId);
	return (
		<>
			{hint === undefined || hintShown ? null : hint.content}
			{props.shown.map(({ field }) => {
				const problem = props.problems.get(field.id);
				return (
					<AnswerControl
						field={field}
						key={field.id}
						sample={props.sample}
						draft={props.drafts[field.id]}
						onChange={(next) => props.onAnswer(field, next)}
						onUnsettledChange={(unsettled) => props.onUnsettledChange?.(field, unsettled)}
						error={
							props.showErrors && problem !== undefined
								? t(answerProblems[problem](field))
								: undefined
						}
						before={
							<>
								{field.id === hint?.fieldId ? hint.content : null}
								{props.notes?.[field.id]}
							</>
						}
					/>
				);
			})}
		</>
	);
}

export function PresetFields(props: {
	readonly sample?: boolean;
	readonly showErrors?: boolean;
	readonly initialPresetId?: string;
	readonly presets: readonly FormPreset[];
	readonly initialAnswers?: TrackerAnswers;
	readonly fields: readonly TrackerField[];
	readonly onChange: (value: PresetFieldsValue) => void;
}) {
	const [choice, setChoice] = useState<PresetChoice>(props.initialPresetId);
	const [edited, setEdited] = useState<Readonly<Record<string, AnswerDraft>>>(() =>
		Object.fromEntries(
			props.fields.flatMap((field) =>
				!field.retired &&
				props.initialAnswers !== undefined &&
				Object.hasOwn(props.initialAnswers, field.id)
					? [[field.id, answerDraft(field, props.initialAnswers[field.id])]]
					: [],
			),
		),
	);
	const preset = choosePreset(props.presets, choice);
	const form = presetAnswers(resolveQuestions(props.fields, preset), {}, edited);
	const value: PresetFieldsValue = {
		answers: form.answers,
		valid: form.problems.size === 0,
		...(preset === null ? {} : { presetId: preset.id }),
	};
	const signature = JSON.stringify(value);
	const published = useRef<null | string>(null);
	const publish = useEffectEvent(() => {
		if (published.current !== signature) {
			published.current = signature;
			props.onChange(value);
		}
	});
	useEffect(() => publish());
	return (
		<div className="grid gap-5">
			{props.presets.length > 0 ? (
				<PresetPicker preset={preset} onChange={setChoice} presets={props.presets} />
			) : null}
			<QuestionList
				shown={form.shown}
				drafts={form.drafts}
				sample={props.sample}
				problems={form.problems}
				showErrors={props.showErrors ?? false}
				onAnswer={(field, next) => setEdited((current) => ({ ...current, [field.id]: next }))}
			/>
		</div>
	);
}
