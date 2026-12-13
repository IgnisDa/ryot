import type { PersonalNotes } from "@ryot-io/contract/modules/applications/history";
import type { TrackerField } from "@ryot-io/contract/modules/applications/trackers";
import { jsonValueEquals } from "@ryot-io/ts-utils/json";

import { designFields } from "#/modules/trackers/draft";
import { type AnswerDraft, buildAnswers } from "#/modules/trackers/records-answers";

export type PersonalDraft = {
	readonly revision: number;
	readonly recordRevision: number;
	readonly fields: readonly TrackerField[];
	readonly edited: Readonly<Record<string, AnswerDraft>>;
};

export const startDraft = (notes: PersonalNotes): PersonalDraft => ({
	edited: {},
	fields: notes.fields,
	revision: notes.revision,
	recordRevision: notes.recordRevision,
});

export const draftPayload = (notes: PersonalNotes, draft: PersonalDraft) => {
	const fields = designFields(draft.fields);
	const built = buildAnswers(fields, notes.answers, draft.edited);
	return {
		problems: built.problems,
		payload: {
			fields,
			target: notes.target,
			answers: built.answers,
			revision: draft.revision,
			recordRevision: draft.recordRevision,
		} satisfies PersonalNotes,
	};
};

export const changesNotes = (notes: PersonalNotes, draft: PersonalDraft) => {
	const { payload, problems } = draftPayload(notes, draft);
	return (
		problems.size > 0 ||
		!jsonValueEquals(payload.fields, notes.fields) ||
		!jsonValueEquals(payload.answers, notes.answers)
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
