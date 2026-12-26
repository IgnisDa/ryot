import { useRef, useState } from "react";

import type { ExerciseSheet } from "./exercise-card";
import type { WorkoutMediaTarget } from "./media-state";

export type EditorOverlay =
	OverlayKind | { readonly kind: OverlayKind; readonly occurrenceId: string };

type OverlayKind =
	| "leave"
	| "finish"
	| "picker"
	| "reload"
	| "details"
	| "discard"
	| "reorder"
	| "supersets"
	| "bulk-delete"
	| "preferences"
	| "delete-exercise"
	| Exclude<ExerciseSheet, "attachments">;

/** What is open over the editor: one sheet or dialog, and the attachments of one part of the draft. */
export function useEditorOverlays() {
	const [current, setCurrent] = useState<EditorOverlay>();
	const [mediaTarget, setMediaTarget] = useState<WorkoutMediaTarget>();
	const detailsTriggerRef = useRef<HTMLButtonElement>(null);
	return {
		current,
		mediaTarget,
		detailsTriggerRef,
		close: () => setCurrent(undefined),
		closeMedia: () => setMediaTarget(undefined),
		open: (overlay: EditorOverlay) => setCurrent(overlay),
		openMedia: (target: WorkoutMediaTarget) => setMediaTarget(target),
		openDetails: (trigger: null | HTMLButtonElement) => {
			detailsTriggerRef.current = trigger;
			setCurrent("details");
		},
	};
}
