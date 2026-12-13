import type { PersonalNotes } from "@ryot-io/contract/modules/applications/history";
import type { TrackerField } from "@ryot-io/contract/modules/applications/trackers";
import { jsonValueEquals } from "@ryot-io/ts-utils/json";

import { designFields } from "#/modules/trackers/draft";
import { type AnswerDraft, buildAnswers } from "#/modules/trackers/records-answers";

export type FollowUpDraft = Omit<FollowUp, "days"> & { readonly days: null | number };
type FollowUp = NonNullable<PersonalNotes["followUp"]>;

export const FOLLOW_UP_DAYS = { minimum: 1, initial: 14, maximum: 3650 } as const;

export type FollowUpChoice = {
	readonly fieldId: string;
	readonly optionId: string;
	readonly fieldName: string;
	readonly archived: boolean;
	readonly optionName: string;
};

export type PersonalDraft = {
	readonly revision: number;
	readonly recordRevision: number;
	readonly fields: readonly TrackerField[];
	readonly followUp?: null | FollowUpDraft;
	readonly edited: Readonly<Record<string, AnswerDraft>>;
};

const choicesOf = (fields: readonly TrackerField[], archived: boolean) =>
	fields.flatMap((field) =>
		field.kind !== "choice" && field.kind !== "multiple"
			? []
			: field.options.flatMap((option) =>
					(!archived && (field.retired || option.retired)) || option.name.trim() === ""
						? []
						: [
								{
									fieldId: field.id,
									optionId: option.id,
									fieldName: field.name,
									optionName: option.name,
									archived: field.retired || option.retired,
								},
							],
				),
	);

export const followUpChoices = (fields: readonly TrackerField[]): readonly FollowUpChoice[] =>
	choicesOf(fields, false);

export const findFollowUpChoice = (
	fields: readonly TrackerField[],
	followUp: null | FollowUpDraft,
) =>
	followUp === null
		? undefined
		: choicesOf(fields, true).find(
				(choice) => choice.fieldId === followUp.fieldId && choice.optionId === followUp.optionId,
			);

export const draftFollowUp = (notes: PersonalNotes, draft: PersonalDraft) => {
	const followUp = draft.followUp === undefined ? (notes.followUp ?? null) : draft.followUp;
	return findFollowUpChoice(draft.fields, followUp) === undefined ? null : followUp;
};

export const followUpDaysValid = (days: null | number) =>
	days !== null &&
	Number.isInteger(days) &&
	days >= FOLLOW_UP_DAYS.minimum &&
	days <= FOLLOW_UP_DAYS.maximum;

export const startDraft = (notes: PersonalNotes): PersonalDraft => ({
	edited: {},
	fields: notes.fields,
	revision: notes.revision,
	recordRevision: notes.recordRevision,
});

export const draftPayload = (notes: PersonalNotes, draft: PersonalDraft) => {
	const fields = designFields(draft.fields);
	const built = buildAnswers(fields, notes.answers, draft.edited);
	const followUp = draftFollowUp(notes, draft);
	const days = followUp?.days ?? null;
	const followUpInvalid = followUp !== null && !followUpDaysValid(days);
	return {
		followUpInvalid,
		problems: built.problems,
		payload: {
			fields,
			target: notes.target,
			answers: built.answers,
			revision: draft.revision,
			recordRevision: draft.recordRevision,
			...(notes.target.kind === "event"
				? {
						followUp:
							followUp === null || days === null
								? null
								: { days, fieldId: followUp.fieldId, optionId: followUp.optionId },
					}
				: {}),
		} satisfies PersonalNotes,
	};
};

export const changesNotes = (notes: PersonalNotes, draft: PersonalDraft) => {
	const { payload, problems, followUpInvalid } = draftPayload(notes, draft);
	return (
		problems.size > 0 ||
		followUpInvalid ||
		!jsonValueEquals(payload.fields, notes.fields) ||
		!jsonValueEquals(payload.answers, notes.answers) ||
		(payload.followUp !== undefined && !jsonValueEquals(payload.followUp, notes.followUp ?? null))
	);
};

export const keepDraftOn = (latest: PersonalNotes, draft: PersonalDraft): PersonalDraft => {
	const mine = new Set(draft.fields.map((field) => field.id));
	return {
		...draft,
		revision: latest.revision,
		recordRevision: latest.recordRevision,
		fields: [...draft.fields, ...latest.fields.filter((field) => !mine.has(field.id))],
	};
};
