import {
	type PluginNavigationTarget,
	usePluginScreenSurface,
} from "@ryot-io/plugin-client-sdk/plugin";
import { useEffect, useRef, useState } from "react";

import type { WorkoutEditorDraft } from "../../shared/workout-editor-draft";
import { useMeasurementLogger } from "../measurements/measurement-logger";
import type { WorkoutEditorContext } from "./controller-types";
import { draftContent } from "./draft-ops";
import { useEditorScroll } from "./scroll";
import { useDiscardAndLeave } from "./use-discard-and-leave";
import { type SavedEntityId, useEditorActions } from "./use-editor-actions";
import { useEditorExercises } from "./use-editor-exercises";
import { useEditorHeading } from "./use-editor-heading";
import { useEditorOverlays } from "./use-editor-overlays";
import { useExerciseRemoval } from "./use-exercise-removal";
import { type PrepareDraft, useInitialDraft } from "./use-initial-draft";
import { useSessionClock } from "./use-session-clock";
import { useWorkoutEditor } from "./use-workout-editor";

/** What the parts of the editor screen share, grouped by the hook that owns each. */
export type EditorModel = ReturnType<typeof useEditorModel>;

/** For the parts that show only while there is a draft to edit. */
export type LoadedEditorProps = {
	readonly editor: EditorModel;
	readonly draft: WorkoutEditorDraft;
	readonly context: WorkoutEditorContext;
};

export type WorkoutEditorRequest = {
	readonly requiresPro?: boolean;
	readonly onStarted?: () => void;
	readonly prepareDraft?: PrepareDraft;
	/** The saved workout or template to edit, whose open edit is resumed without asking. */
	readonly editingId?: string | undefined;
	readonly target: PluginNavigationTarget;
	readonly pendingAddExerciseId?: string | undefined;
	readonly onSaved?: (entityId: SavedEntityId) => void;
};

export function useEditorModel(input: WorkoutEditorRequest) {
	const { isActive, floatingRoot, scrollRootRef } = usePluginScreenSurface();
	const session = useWorkoutEditor(input.target);
	const { saving, snapshot, controller } = session;
	const { context } = snapshot;
	const draft = snapshot.status === "ready" ? snapshot.draft : undefined;
	const loaded = draft === undefined || context === undefined ? undefined : { draft, context };
	const editorRoot = useRef<HTMLDivElement>(null);
	const overlays = useEditorOverlays();
	const measurement = useMeasurementLogger();
	const exercises = useEditorExercises(draft, controller);
	const scrollTo = useEditorScroll({
		editorRoot,
		floatingRoot,
		active: isActive,
		scrollRoot: scrollRootRef,
	});
	const actions = useEditorActions({
		draft,
		session,
		overlays,
		scrollTo,
		exercises,
		onSaved: input.onSaved,
		pendingAddExerciseId: input.pendingAddExerciseId,
	});
	const [prepared, setPrepared] = useState<{
		readonly draftId: string;
		readonly content: string;
	}>();
	const request = useInitialDraft({
		draft,
		saving,
		context,
		isActive,
		controller,
		message: actions.message,
		editingId: input.editingId,
		onStarted: input.onStarted,
		requiresPro: input.requiresPro,
		setMessage: actions.setMessage,
		snapshotStatus: snapshot.status,
		prepareDraft: input.prepareDraft,
		onPrepared: (initial) =>
			setPrepared({ draftId: initial.draftId, content: draftContent(initial) }),
	});
	const activeSetId = draft?.activeSetId;
	const activeOccurrenceId = draft?.activeOccurrenceId;
	useEffect(() => {
		if (activeOccurrenceId === undefined || !isActive) {
			return;
		}
		scrollTo(
			activeSetId === undefined ? `occurrence-${activeOccurrenceId}` : `set-${activeSetId}`,
			`occurrence-${activeOccurrenceId}`,
		);
	}, [activeOccurrenceId, activeSetId, isActive, scrollTo]);

	const clock = useSessionClock({ draft, active: isActive, change: actions.change });
	const heading = useEditorHeading(draft, session.saved);
	const removal = useExerciseRemoval({ draft, change: actions.change, names: exercises.names });

	const live = draft?.mode.kind === "live";
	const disabled = snapshot.status !== "ready" || saving || draft?.submission !== undefined;
	const uploading = snapshot.status === "ready" && snapshot.uploading;
	const locked = disabled || request.existingGuard || request.starting;
	const discardAndLeave = useDiscardAndLeave({
		overlays,
		controller,
		run: actions.run,
		guarded:
			isActive &&
			loaded !== undefined &&
			!live &&
			!disabled &&
			!uploading &&
			!request.existingGuard,
		untouched:
			draft !== undefined &&
			prepared?.draftId === draft.draftId &&
			prepared.content === draftContent(draft),
	});

	return {
		clock,
		draft,
		loaded,
		actions,
		context,
		heading,
		removal,
		request,
		session,
		overlays,
		scrollTo,
		exercises,
		editorRoot,
		measurement,
		discardAndLeave,
		active: isActive,
		onSaved: input.onSaved,
		status: {
			live,
			locked,
			disabled,
			template: heading.template,
			discardBlocked: disabled || uploading,
			historical: draft?.mode.kind === "historical",
			saveBlocked: locked || uploading || !exercises.complete,
			paused: live && draft.activeDurationStartedAt === undefined && draft.endedAt === undefined,
		},
	};
}
