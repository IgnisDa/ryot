import { useState } from "react";

import type {
	WorkoutEditorDraft,
	WorkoutEditorOccurrence,
} from "../../shared/workout-editor-draft";
import { useFitnessMessages } from "../messages";
import { removeWorkoutItems, restoreWorkoutOccurrence } from "./actions";
import type { RemovedExercise } from "./undo-removal";
import type { useEditorActions } from "./use-editor-actions";

export function useExerciseRemoval(input: {
	readonly names: ReadonlyMap<string, string>;
	readonly draft: undefined | WorkoutEditorDraft;
	readonly change: ReturnType<typeof useEditorActions>["change"];
}) {
	const text = useFitnessMessages();
	const { names, change, draft: before } = input;
	const [removed, setRemoved] = useState<RemovedExercise>();
	return {
		dismiss: () => setRemoved(undefined),
		removed: removed?.before.draftId === before?.draftId ? removed : undefined,
		undo: () => {
			if (removed !== undefined) {
				change((draft) => restoreWorkoutOccurrence(draft, removed.before, removed.occurrenceId));
				setRemoved(undefined);
			}
		},
		remove: ({ clientId, exerciseId }: WorkoutEditorOccurrence) => {
			if (before !== undefined && change((draft) => removeWorkoutItems(draft, [clientId], []))) {
				setRemoved({
					before,
					occurrenceId: clientId,
					name: names.get(exerciseId) ?? text("client.editor.exercise"),
				});
			}
		},
	};
}
