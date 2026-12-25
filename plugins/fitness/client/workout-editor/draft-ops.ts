import type {
	WorkoutEditorDisplay,
	WorkoutEditorDraft,
	WorkoutEditorOccurrence,
	WorkoutEditorSet,
} from "../../shared/workout-editor-draft";
import {
	resolveWorkoutRestTime,
	type WorkoutExerciseOverrides,
	type WorkoutRestSettings,
} from "../../shared/workout-editor-preferences";
import { durationDisplayUnit, storageWorkoutDisplay } from "../../shared/workout-units";

export type DraftChange = (transform: (draft: WorkoutEditorDraft) => WorkoutEditorDraft) => void;

type Superset = WorkoutEditorDraft["supersets"][number];

const defaultOccurrenceDisplay: WorkoutEditorDisplay = {
	...storageWorkoutDisplay,
	durationUnit: durationDisplayUnit(),
};

export const occurrenceDisplay = (occurrence: WorkoutEditorOccurrence) =>
	occurrence.display ?? defaultOccurrenceDisplay;

export const resolveSetRestTime = (
	set: Pick<WorkoutEditorSet, "setLot" | "restChoice">,
	settings: Partial<WorkoutRestSettings>,
	overrides: WorkoutExerciseOverrides,
) =>
	resolveWorkoutRestTime({
		settings,
		overrides,
		lot: set.setLot,
		explicitSeconds: set.restChoice.kind === "explicit" ? set.restChoice.seconds : undefined,
	});

export const updateOccurrence = (
	draft: WorkoutEditorDraft,
	id: string,
	change: (occurrence: WorkoutEditorOccurrence) => WorkoutEditorOccurrence,
): WorkoutEditorDraft => {
	const occurrences = draft.occurrences.map((occurrence) =>
		occurrence.clientId === id ? change(occurrence) : occurrence,
	);
	return occurrences.every((occurrence, index) => occurrence === draft.occurrences[index])
		? draft
		: { ...draft, occurrences };
};

export const updateSet = (
	draft: WorkoutEditorDraft,
	occurrenceId: string,
	setId: string,
	change: (set: WorkoutEditorSet) => WorkoutEditorSet,
) =>
	updateOccurrence(draft, occurrenceId, (occurrence) => ({
		...occurrence,
		sets: occurrence.sets.map((set) => (set.clientId === setId ? change(set) : set)),
	}));

/** Stores `seconds` as the set's explicit rest, so later setting changes no longer alter it. */
export const setExplicitRest = (
	draft: WorkoutEditorDraft,
	occurrenceId: string,
	setId: string,
	seconds: number,
) =>
	updateSet(draft, occurrenceId, setId, (set) => ({
		...set,
		restChoice: { kind: "explicit", seconds: String(seconds) },
	}));

export const isTemplateDraft = (draft: WorkoutEditorDraft) =>
	draft.mode.kind === "template-create" || draft.mode.kind === "template-edit";

export const supersetOf = (draft: WorkoutEditorDraft, occurrenceId: string) =>
	draft.supersets.find(({ occurrenceIds }) => occurrenceIds.includes(occurrenceId));

export const supersetOrderedIds = (draft: WorkoutEditorDraft, group: Superset) =>
	draft.occurrences
		.filter(({ clientId }) => group.occurrenceIds.includes(clientId))
		.map(({ clientId }) => clientId);

/** Makes `occurrenceIds` a superset, next to each other where the first of them stands. */
export const groupSuperset = (draft: WorkoutEditorDraft, group: Superset): WorkoutEditorDraft => {
	const isMember = ({ clientId }: { readonly clientId: string }) =>
		group.occurrenceIds.includes(clientId);
	const members = draft.occurrences.filter(isMember);
	return {
		...draft,
		occurrences: draft.occurrences.flatMap((occurrence) => {
			if (!isMember(occurrence)) {
				return [occurrence];
			}
			return occurrence === members[0] ? members : [];
		}),
		supersets: [
			...pruneSupersets(
				draft.supersets.filter(({ clientId }) => clientId !== group.clientId),
				(id) => !group.occurrenceIds.includes(id),
			),
			group,
		],
	};
};

/** What someone entered, without what the editor itself keeps track of. */
export const draftContent = (draft: WorkoutEditorDraft) =>
	JSON.stringify(draft, (key, value: unknown) =>
		["activeSetId", "isCollapsed", "activeOccurrenceId"].includes(key) ? undefined : value,
	);

export const pruneSupersets = (
	supersets: WorkoutEditorDraft["supersets"],
	keep: (occurrenceId: string) => boolean,
): WorkoutEditorDraft["supersets"] =>
	supersets.flatMap((group) => {
		const occurrenceIds = group.occurrenceIds.filter(keep);
		return occurrenceIds.length < 2 ? [] : [{ ...group, occurrenceIds }];
	});

export const focusOccurrence = (
	draft: WorkoutEditorDraft,
	occurrenceId: string | undefined,
	setId?: string,
): WorkoutEditorDraft => ({
	...draft,
	activeSetId: setId,
	activeOccurrenceId: occurrenceId,
	occurrences: draft.occurrences.map((occurrence) =>
		occurrence.clientId === occurrenceId ? { ...occurrence, isCollapsed: false } : occurrence,
	),
});
