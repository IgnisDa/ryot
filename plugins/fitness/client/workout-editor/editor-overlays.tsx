import { type Text, useDisplayText } from "@ryot-io/plugin-client-sdk/react";
import { Button, DestructiveConfirmation, Dialog } from "@ryot-io/plugin-ui-sdk";
import { useState } from "react";

import type { WorkoutEditorDraft } from "../../shared/workout-editor-draft";
import { MeasurementDialogs } from "../measurements/measurement-logger";
import { useFitnessMessages } from "../messages";
import { changeOccurrenceDisplay, removeWorkoutItems } from "./actions";
import { isWorkoutEditorSaving } from "./controller-types";
import { updateOccurrence } from "./draft-ops";
import { ExercisePicker } from "./exercise-picker";
import { ExerciseNotesSheet } from "./instructions";
import { WorkoutMediaOverlay } from "./media";
import { removeDraftMedia } from "./media-state";
import {
	BulkDeleteOverlay,
	HistoryOverlay,
	HistoryRequiresPro,
	ReorderOverlay,
	SupersetOverlay,
} from "./overlays";
import { UnitsAndDefaultsSheet } from "./preferences";
import type { SavedEntityId } from "./use-editor-actions";
import type { EditorModel } from "./use-editor-model";
import { FinishReview, WorkoutDetailsSheet, WorkoutPreferencesSheet } from "./workout-sheets";

type RetainedSheet = (
	| { readonly kind: "reorder"; readonly scrollTarget?: string }
	| { readonly kind: "finish"; readonly savedId?: SavedEntityId }
) & {
	readonly draft: WorkoutEditorDraft;
	readonly occurrenceId: string | undefined;
	readonly names: ReadonlyMap<string, string>;
};

export function EditorOverlays(props: { readonly editor: EditorModel }) {
	const text = useFitnessMessages();
	const displayText = useDisplayText();
	const { editor } = props;
	const { draft, status, actions, context, request, exercises, measurement } = editor;
	const { snapshot, controller } = editor.session;
	const { mediaTarget, close: onClose, current: overlay } = editor.overlays;
	const { names } = exercises;
	const kind = typeof overlay === "string" ? overlay : overlay?.kind;
	const occurrenceId = typeof overlay === "object" ? overlay.occurrenceId : undefined;
	const [sheet, setSheet] = useState<RetainedSheet>();
	if (
		draft !== undefined &&
		(kind === "reorder" || kind === "finish") &&
		(sheet?.kind !== kind ||
			sheet.draft !== draft ||
			sheet.names !== names ||
			sheet.occurrenceId !== occurrenceId ||
			(sheet.kind === "reorder" && sheet.scrollTarget !== undefined))
	) {
		setSheet({ kind, draft, names, occurrenceId });
	}
	const closeSheet = () => {
		setSheet(undefined);
		if (sheet?.kind === "finish" && sheet.savedId !== undefined) {
			editor.onSaved?.(sheet.savedId);
		} else if (
			kind === undefined &&
			sheet?.kind === "reorder" &&
			sheet.scrollTarget !== undefined
		) {
			editor.scrollTo(`occurrence-${sheet.scrollTarget}`);
		}
	};
	const currentSheetDraft = draft?.draftId === sheet?.draft.draftId ? draft : undefined;
	const currentOccurrence = draft?.occurrences.find(({ clientId }) => clientId === occurrenceId);
	const currentExercise =
		currentOccurrence === undefined ? undefined : exercises.find(currentOccurrence.exerciseId);
	const exerciseName = currentExercise?.name ?? text("client.overlays.exercise-unavailable");
	const pro = context?.pro === true;
	const live = draft === undefined || draft.mode.kind === "live";
	let mediaLabel: Text = text(
		status.template ? "client.editor.media-template" : "client.editor.media-workout",
	);
	if (mediaTarget?.kind === "occurrence") {
		const mediaExerciseId = draft?.occurrences.find(
			({ clientId }) => clientId === mediaTarget.occurrenceId,
		)?.exerciseId;
		const mediaName = mediaExerciseId === undefined ? undefined : names.get(mediaExerciseId);
		mediaLabel =
			mediaName === undefined ? text("client.overlays.exercise-fallback") : displayText(mediaName);
	}
	const replacing = kind === "replace" ? currentOccurrence : undefined;
	return (
		<>
			<MeasurementDialogs
				key="measurements"
				onClose={measurement.close}
				dialog={measurement.dialog}
				trigger={measurement.trigger}
			/>
			<Dialog
				size="sm"
				key="requires-pro"
				closeButton={false}
				onClose={request.finishRequest}
				title={text("client.overlays.pro-title")}
				closeLabel={text("client.overlays.return")}
				open={request.requestBlocked && !request.requestHandled}
				footer={
					<Button onClick={request.finishRequest}>
						{draft === undefined
							? text("client.overlays.return")
							: text("client.overlays.resume-draft")}
					</Button>
				}
			/>
			{mediaTarget !== undefined && draft !== undefined && snapshot.status === "ready" ? (
				<WorkoutMediaOverlay
					key="media"
					draft={draft}
					label={mediaLabel}
					target={mediaTarget}
					disabled={status.locked}
					uploading={snapshot.uploading}
					onClose={editor.overlays.closeMedia}
					canUpload={mediaTarget.kind !== "workout" || pro}
					onUpload={(uploadKind, file) => controller.uploadMedia(mediaTarget, uploadKind, file)}
					onRemove={(removeKind, asset) =>
						actions.change((current) => removeDraftMedia(current, mediaTarget, removeKind, asset))
					}
				/>
			) : null}
			{request.existingGuard && draft !== undefined ? (
				<Dialog
					size="sm"
					closeButton={false}
					key="existing-draft"
					onClose={request.finishRequest}
					closeLabel={
						live ? text("client.overlays.existing-close") : text("client.home.draft-edit-resume")
					}
					title={
						live
							? text("client.overlays.existing-title")
							: text("client.overlays.existing-edit-title")
					}
					footer={
						<>
							<Button
								variant="dangerGhost"
								disabled={status.disabled}
								onClick={() => actions.run(controller.discard())}
							>
								{text("client.overlays.discard-start")}
							</Button>
							<Button onClick={request.finishRequest}>
								{live
									? text("client.home.draft-live-resume")
									: text("client.home.draft-edit-resume")}
							</Button>
						</>
					}
					description={
						live
							? text("client.overlays.existing-description", {
									name: draft.name,
									pending: status.disabled ? "yes" : "no",
									total: draft.occurrences.flatMap(({ sets }) => sets).length,
									done: draft.occurrences
										.flatMap(({ sets }) => sets)
										.filter(({ included }) => included).length,
								})
							: text("client.overlays.existing-edit-description", { name: draft.name })
					}
				/>
			) : null}
			{kind === "picker" || replacing !== undefined ? (
				<ExercisePicker
					key="picker"
					onClose={onClose}
					onApply={(selected) => actions.applyExercises(selected, replacing)}
					{...(replacing === undefined
						? {}
						: {
								replacement: {
									kind: replacing.exerciseKind,
									excludeIds: [replacing.exerciseId],
									name: currentExercise?.name ?? text("client.overlays.exercise-fallback"),
								},
							})}
				/>
			) : null}
			{draft !== undefined ? (
				<WorkoutDetailsSheet
					key="details"
					draft={draft}
					onClose={onClose}
					disabled={status.locked}
					open={kind === "details"}
					onChange={actions.change}
					triggerRef={editor.overlays.detailsTriggerRef}
				/>
			) : null}
			{kind === "preferences" && actions.local !== undefined ? (
				<WorkoutPreferencesSheet
					pro={pro}
					key="preferences"
					onClose={onClose}
					disabled={status.locked}
					onChange={actions.change}
					preferences={actions.local}
				/>
			) : null}
			{sheet?.kind === "reorder" ? (
				<ReorderOverlay
					key="reorder"
					onClose={onClose}
					onClosed={closeSheet}
					onChange={actions.change}
					draft={currentSheetDraft ?? sheet.draft}
					initialOccurrenceId={sheet.occurrenceId}
					open={kind === "reorder" && draft !== undefined}
					onPickUp={() => actions.hapticFeedback("impact")}
					onDrop={() => actions.hapticFeedback("selection")}
					names={currentSheetDraft === undefined ? sheet.names : names}
					onMoved={(id) => {
						setSheet({ ...sheet, scrollTarget: id });
						onClose();
					}}
				/>
			) : null}
			{kind === "bulk-delete" && draft !== undefined ? (
				<BulkDeleteOverlay
					draft={draft}
					names={names}
					key="bulk-delete"
					onClose={onClose}
					onChange={actions.change}
					onDeletedSets={() => actions.feedback("delete-set")}
				/>
			) : null}
			{kind === "supersets" && draft !== undefined ? (
				<SupersetOverlay
					draft={draft}
					names={names}
					key="supersets"
					onClose={onClose}
					onChange={actions.change}
					initialOccurrenceId={occurrenceId}
				/>
			) : null}
			{kind === "defaults" && currentExercise !== undefined && currentOccurrence !== undefined ? (
				<UnitsAndDefaultsSheet
					key="defaults"
					onClose={onClose}
					exercise={currentExercise}
					occurrence={currentOccurrence}
					onDisplay={(display) =>
						actions.change((current) =>
							updateOccurrence(current, currentOccurrence.clientId, (occurrence) =>
								changeOccurrenceDisplay(occurrence, display),
							),
						)
					}
				/>
			) : null}
			{kind === "notes" && currentOccurrence !== undefined ? (
				<ExerciseNotesSheet
					key="notes"
					onClose={onClose}
					exercise={currentExercise}
					occurrence={currentOccurrence}
					disabled={status.disabled || request.existingGuard}
					onNotes={(notes) =>
						actions.change((current) =>
							updateOccurrence(current, currentOccurrence.clientId, (occurrence) => ({
								...occurrence,
								notes,
							})),
						)
					}
				/>
			) : null}
			{kind === "history" && currentOccurrence !== undefined && pro ? (
				<HistoryOverlay
					key="history"
					onClose={onClose}
					exerciseName={exerciseName}
					beforeStartedAt={draft?.startedAt}
					exerciseId={currentOccurrence.exerciseId}
					imperial={context.settings.unitSystem === "imperial"}
					onAppend={(rows) => actions.appendHistory(currentOccurrence, rows)}
					excludeWorkoutId={draft?.mode.kind === "historical" ? draft.mode.entityId : undefined}
				/>
			) : null}
			{kind === "history" && currentOccurrence !== undefined && !pro ? (
				<HistoryRequiresPro key="history-pro" onClose={onClose} exerciseName={exerciseName} />
			) : null}
			{kind === "reload" ? (
				<DestructiveConfirmation
					onClose={onClose}
					title={text("client.overlays.reload-title")}
					cancelLabel={text("client.overlays.keep-draft")}
					detail={text("client.overlays.reload-description")}
					actionLabel={text("client.overlays.reload-confirm")}
					onConfirm={() => actions.reloadSaved(request.markStarted)}
				/>
			) : null}
			{sheet?.kind === "finish" ? (
				<FinishReview
					key="finish"
					onClose={onClose}
					onClosed={closeSheet}
					now={editor.clock.now}
					open={kind === "finish"}
					draft={currentSheetDraft ?? sheet.draft}
					names={currentSheetDraft === undefined ? sheet.names : names}
					saving={isWorkoutEditorSaving(snapshot) || draft === undefined}
					onSave={() =>
						actions.save((savedId) => {
							setSheet({ ...sheet, savedId });
							onClose();
						})
					}
				/>
			) : null}
			{kind === "leave" && draft !== undefined ? (
				<Dialog
					size="sm"
					key="leave"
					onClose={onClose}
					title={text("client.wsheets.save-changes-title")}
					closeLabel={text("client.overlays.keep-editing")}
					description={text("client.overlays.leave-description", { name: draft.name })}
					footer={
						<>
							<Button
								variant="dangerGhost"
								disabled={status.disabled}
								onClick={editor.discardAndLeave}
							>
								{text("client.overlays.discard-changes")}
							</Button>
							<Button
								disabled={status.saveBlocked}
								onClick={() => {
									onClose();
									actions.save();
								}}
							>
								{text("client.editor.save-changes")}
							</Button>
						</>
					}
				/>
			) : null}
			{kind === "discard" ? (
				<DestructiveConfirmation
					onClose={onClose}
					onConfirm={editor.discardAndLeave}
					detail={text("client.overlays.discard-description")}
					cancelLabel={
						live ? text("client.overlays.keep-logging") : text("client.overlays.keep-editing")
					}
					actionLabel={
						live ? text("client.overlays.discard-workout") : text("client.overlays.discard-changes")
					}
					title={
						live
							? text("client.overlays.discard-workout-title")
							: text("client.overlays.discard-changes-title")
					}
				/>
			) : null}
			{kind === "delete-exercise" && currentOccurrence !== undefined ? (
				<DestructiveConfirmation
					onClose={onClose}
					key="delete-exercise"
					actionDisabled={status.locked}
					cancelLabel={text("client.overlays.keep-exercise")}
					title={text("client.overlays.delete-exercise-title")}
					actionLabel={text("client.overlays.delete-exercise")}
					detail={text("client.overlays.delete-exercise-description")}
					onConfirm={() => {
						if (!status.locked) {
							actions.change((current) =>
								removeWorkoutItems(current, [currentOccurrence.clientId], []),
							);
							onClose();
						}
					}}
				/>
			) : null}
		</>
	);
}
