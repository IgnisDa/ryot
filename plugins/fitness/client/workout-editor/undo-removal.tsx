import { useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";
import { ActivityTray } from "@ryot-io/plugin-ui-sdk";

import type { WorkoutEditorDraft } from "../../shared/workout-editor-draft";
import { useFitnessMessages } from "../messages";

const undoMilliseconds = 8000;

export type RemovedExercise = {
	readonly name: string;
	readonly occurrenceId: string;
	/** The draft as it was just before the removal. */
	readonly before: WorkoutEditorDraft;
};

export function UndoRemoval(props: {
	readonly onUndo: () => void;
	readonly onDismiss: () => void;
	readonly removed: undefined | RemovedExercise;
}) {
	const text = useFitnessMessages();
	const { compact, safeAreaTop } = useRyotViewport();
	const { removed } = props;
	const title =
		removed === undefined
			? undefined
			: text("client.editor.exercise-removed", { name: removed.name });
	return (
		<ActivityTray
			compact={compact}
			announcement={title ?? ""}
			label={text("client.editor.editor-actions")}
			edge={compact ? { side: "top", inset: safeAreaTop } : { inset: 0, side: "bottom" }}
			entries={
				removed === undefined || title === undefined
					? []
					: [
							{
								title,
								status: "",
								brief: true,
								tone: "success",
								id: removed.occurrenceId,
								timeout: undoMilliseconds,
								onDismiss: props.onDismiss,
								source: text("client.editor.exercise"),
								actions: [{ onClick: props.onUndo, label: text("common.action.undo") }],
							},
						]
			}
		/>
	);
}
