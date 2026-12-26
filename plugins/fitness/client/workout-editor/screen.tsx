import {
	createUuid,
	type PluginNavigationTarget,
	usePluginScreenSurface,
	useRyotViewport,
} from "@ryot-io/plugin-client-sdk/plugin";
import {
	collectManagedAssetLocators,
	ManagedAssetProvider,
	type Text,
	useDisplayText,
	useNow,
	usePluginNavigation,
	useRyotQuery,
	useRyotSchedule,
} from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { MotionList, useBackGuard } from "@ryot-io/plugin-ui-sdk";
import { useEffect, useMemo, useRef, useState } from "react";

import type {
	WorkoutEditorDraft,
	WorkoutEditorOccurrence,
} from "../../shared/workout-editor-draft";
import { useMeasurementLogger } from "../measurements/measurement-logger";
import { useFitnessMessageBuilder, useFitnessMessages } from "../messages";
import { setTitles } from "../set-lots";
import {
	cycleWorkoutSuperset,
	defaultWorkoutName,
	emptyWorkoutDraft,
	removeWorkoutItems,
	restoreWorkoutOccurrence,
	workoutProgressTarget,
} from "./actions";
import { toIso } from "./clock";
import { draftContent, focusOccurrence, isTemplateDraft } from "./draft-ops";
import { CompactBarActions, CompactDock, CompactEditor, WideEditor } from "./editor-layouts";
import { EditorNotices } from "./editor-notices";
import { type EditorOverlay, EditorOverlays } from "./editor-overlays";
import { EditorStates } from "./editor-states";
import { ExerciseCard } from "./exercise-card";
import type { WorkoutMediaTarget } from "./media-state";
import type { PickerExercise } from "./picker-model";
import { editorExercisesQuery } from "./queries";
import { useEditorScroll } from "./scroll";
import { occurrenceSegments, SupersetGroup } from "./superset-group";
import {
	hasDockTimers,
	resetStopwatch,
	stopwatchSeconds,
	toggleStopwatch,
	toggleWorkoutPause,
} from "./timers";
import { type RemovedExercise, UndoRemoval } from "./undo-removal";
import { type SavedEntityId, useEditorActions } from "./use-editor-actions";
import { type PrepareDraft, useInitialDraft } from "./use-initial-draft";
import { useWorkoutEditor } from "./use-workout-editor";
import { workoutMenuItems } from "./workout-menu";

const draftHeading = (draft: WorkoutEditorDraft) => ({
	name: draft.name.trim(),
	template: isTemplateDraft(draft),
});

export function WorkoutEditorScreen(props: {
	readonly requiresPro?: boolean;
	readonly onStarted?: () => void;
	readonly prepareDraft?: PrepareDraft;
	/** The saved workout or template to edit, whose open edit is resumed without asking. */
	readonly editingId?: string | undefined;
	readonly target: PluginNavigationTarget;
	readonly pendingAddExerciseId?: string | undefined;
	readonly onSaved?: (entityId: SavedEntityId) => void;
}) {
	const displayText = useDisplayText();
	const text = useFitnessMessages();
	const stamped = useFitnessMessageBuilder();
	const { prepareDraft } = props;
	const schedule = useRyotSchedule();
	const navigation = usePluginNavigation();
	const { compact, safeAreaBottom } = useRyotViewport();
	const { isActive, floatingRoot, scrollRootRef } = usePluginScreenSurface();
	const { saved, sounds, saving, snapshot, controller } = useWorkoutEditor(props.target);
	const [overlay, setOverlay] = useState<EditorOverlay>();
	const [leaving, setLeaving] = useState(false);
	const [removed, setRemoved] = useState<RemovedExercise>();
	const [mediaTarget, setMediaTarget] = useState<WorkoutMediaTarget>();
	const editorRoot = useRef<HTMLDivElement>(null);
	const detailsTriggerRef = useRef<HTMLButtonElement>(null);
	const editorDraft = snapshot.status === "ready" ? snapshot.draft : undefined;
	const measurement = useMeasurementLogger();
	const now = useNow(
		1000,
		isActive && editorDraft?.mode.kind === "live" && editorDraft.endedAt === undefined,
	);
	const exercises = useRyotQuery(editorExercisesQuery, {
		exerciseIds: [
			...new Set(editorDraft?.occurrences.map(({ exerciseId }) => exerciseId) ?? []),
		].sort(),
	});
	const context = snapshot.context;
	const [picked, setPicked] = useState<readonly PickerExercise[]>([]);
	useEffect(() => {
		if (exercises.data !== undefined) {
			controller.setExerciseNames(exercises.data);
		}
	}, [controller, exercises.data]);
	const close = () => setOverlay(undefined);
	const openDetails = (trigger: null | HTMLButtonElement) => {
		detailsTriggerRef.current = trigger;
		setOverlay("details");
	};
	const scrollToEditorTarget = useEditorScroll({
		editorRoot,
		floatingRoot,
		active: isActive,
		scrollRoot: scrollRootRef,
	});
	const actions = useEditorActions({
		saved,
		saving,
		sounds,
		context,
		controller,
		draft: editorDraft,
		closeOverlay: close,
		onSaved: props.onSaved,
		exercises: exercises.data,
		scrollTo: scrollToEditorTarget,
		closeMedia: () => setMediaTarget(undefined),
		pendingAddExerciseId: props.pendingAddExerciseId,
		onPicked: (chosen) => setPicked((current) => [...current, ...chosen]),
	});
	const { local, change, invalid, message, setInvalid, setMessage } = actions;
	const [prepared, setPrepared] = useState<{
		readonly draftId: string;
		readonly content: string;
	}>();
	const request = useInitialDraft({
		saving,
		context,
		message,
		isActive,
		controller,
		setMessage,
		prepareDraft,
		draft: editorDraft,
		editingId: props.editingId,
		onStarted: props.onStarted,
		requiresPro: props.requiresPro,
		snapshotStatus: snapshot.status,
		onPrepared: (draft) => setPrepared({ draftId: draft.draftId, content: draftContent(draft) }),
	});
	useEffect(() => {
		if (editorDraft?.activeOccurrenceId === undefined || !isActive) {
			return;
		}
		scrollToEditorTarget(
			editorDraft.activeSetId === undefined
				? `occurrence-${editorDraft.activeOccurrenceId}`
				: `set-${editorDraft.activeSetId}`,
			`occurrence-${editorDraft.activeOccurrenceId}`,
		);
	}, [editorDraft?.activeOccurrenceId, editorDraft?.activeSetId, isActive, scrollToEditorTarget]);

	const names = useMemo(
		() => new Map([...picked, ...(exercises.data ?? [])].map(({ id, name }) => [id, name])),
		[exercises.data, picked],
	);
	const disabled = snapshot.status !== "ready" || saving || editorDraft?.submission !== undefined;
	const uploading = snapshot.status === "ready" && snapshot.uploading;
	const locked = disabled || request.existingGuard || request.starting;
	const ready = snapshot.status === "ready" && editorDraft !== undefined && context !== undefined;
	const live = editorDraft?.mode.kind === "live";
	const historical = editorDraft?.mode.kind === "historical";
	const shown = editorDraft === undefined ? undefined : draftHeading(editorDraft);
	const [savedHeading, setSavedHeading] = useState(shown);
	if (
		shown !== undefined &&
		(shown.name !== savedHeading?.name || shown.template !== savedHeading.template)
	) {
		setSavedHeading(shown);
	}
	const heading = shown ?? (saved === undefined ? undefined : savedHeading);
	const template = heading?.template === true;
	const paused =
		live && editorDraft.activeDurationStartedAt === undefined && editorDraft.endedAt === undefined;
	const saveBlocked =
		locked ||
		uploading ||
		exercises.isPending ||
		exercises.isError ||
		exercises.isFetching ||
		editorDraft?.occurrences.some((occurrence) => !names.has(occurrence.exerciseId)) === true;
	const workoutAttachments =
		editorDraft === undefined ? 0 : editorDraft.images.length + editorDraft.videos.length;
	const stopwatch = editorDraft === undefined ? 0 : stopwatchSeconds(editorDraft, now);
	const progressTarget = editorDraft === undefined ? undefined : workoutProgressTarget(editorDraft);
	const currentSetId = progressTarget?.set.clientId;
	const nextSet =
		progressTarget === undefined
			? undefined
			: {
					setId: progressTarget.set.clientId,
					name: names.get(progressTarget.occurrence.exerciseId) ?? text("client.editor.exercise"),
					title:
						setTitles(
							text,
							progressTarget.occurrence.sets.map(({ setLot }) => setLot),
						)[progressTarget.occurrence.sets.indexOf(progressTarget.set)] ?? "",
				};

	let mediaLabel: Text = template
		? text("client.editor.media-template")
		: text("client.editor.media-workout");
	if (mediaTarget?.kind === "occurrence") {
		const mediaExerciseId = editorDraft?.occurrences.find(
			({ clientId }) => clientId === mediaTarget.occurrenceId,
		)?.exerciseId;
		mediaLabel =
			mediaExerciseId === undefined
				? text("client.overlays.exercise-fallback")
				: displayText(names.get(mediaExerciseId) ?? text("client.overlays.exercise-fallback"));
	}
	const screenTitle = heading?.name;
	const screenTitleText =
		screenTitle === undefined || screenTitle === ""
			? stamped("client.editor.screen-title")
			: screenTitle;
	const title = displayText(screenTitleText);
	const discardLabel = live
		? text("client.overlays.discard-workout")
		: text("client.overlays.discard-changes");

	const togglePause = () => change((draft) => toggleWorkoutPause(draft, schedule.now()).draft);
	const toggleStopwatchRunning = () =>
		change((draft) => toggleStopwatch(draft, schedule.now()).draft);
	const openWorkoutMedia = () => setMediaTarget({ kind: "workout" });
	const startEmpty = (asTemplate: boolean) => {
		if (context !== undefined) {
			const startedAt = toIso(schedule.now());
			actions.run(
				controller.start(
					emptyWorkoutDraft({
						now: startedAt,
						id: createUuid(),
						template: asTemplate,
						settings: context.settings,
						name: defaultWorkoutName(text, {
							now: startedAt,
							template: asTemplate,
							timeZone: context.timeZone,
						}),
					}),
				),
			);
		}
	};
	const discardAndLeave = () =>
		actions.run(
			controller.discard().pipe(
				Effect.tap((discarded) =>
					Effect.sync(() => {
						if (discarded) {
							setMediaTarget(undefined);
							close();
							setLeaving(true);
						}
					}),
				),
			),
		);
	useEffect(() => {
		if (leaving) {
			navigation.back();
		}
	}, [leaving, navigation]);
	const untouched =
		editorDraft !== undefined &&
		prepared?.draftId === editorDraft.draftId &&
		prepared.content === draftContent(editorDraft);
	useBackGuard(
		isActive && !leaving && ready && !live && !disabled && !uploading && !request.existingGuard,
		untouched ? discardAndLeave : () => setOverlay("leave"),
	);

	const timerProps = {
		now,
		names,
		nextSet,
		onChange: change,
		disabled: locked,
		onSkipRest: actions.skipRest,
		onStartRest: actions.startRest,
		onFinishExecution: actions.finishExecution,
	};
	const removeExercise = ({ clientId, exerciseId }: WorkoutEditorOccurrence) => {
		const before = editorDraft;
		if (before !== undefined && change((draft) => removeWorkoutItems(draft, [clientId], []))) {
			setRemoved({
				before,
				occurrenceId: clientId,
				name: names.get(exerciseId) ?? text("client.editor.exercise"),
			});
		}
	};
	const undoRemoval = () => {
		if (removed !== undefined) {
			change((draft) => restoreWorkoutOccurrence(draft, removed.before, removed.occurrenceId));
			setRemoved(undefined);
		}
	};
	const exerciseCard = (occurrence: WorkoutEditorOccurrence, grouped: boolean) =>
		editorDraft === undefined || context === undefined ? null : (
			<ExerciseCard
				now={now}
				grouped={grouped}
				onChange={change}
				invalid={invalid}
				pro={context.pro}
				draft={editorDraft}
				disabled={disabled}
				occurrence={occurrence}
				key={occurrence.clientId}
				settings={context.settings}
				currentSetId={currentSetId}
				onDeletedSet={() => actions.feedback("delete-set")}
				onPrevious={(set) => actions.copyPrevious(occurrence, set)}
				onConfirm={(set) => actions.confirm(occurrence, set, true)}
				picked={picked.find(({ id }) => id === occurrence.exerciseId)}
				countdownEnabled={local?.startTimerForDurationExercises ?? false}
				onStartExecution={(set) => actions.confirm(occurrence, set, false)}
				exercise={exercises.data?.find(({ id }) => id === occurrence.exerciseId)}
				onManage={(kind) => setOverlay({ kind, occurrenceId: occurrence.clientId })}
				onAddedSet={(setId) => {
					actions.feedback("add-set");
					scrollToEditorTarget(`set-${setId}`);
				}}
				onSetChanged={(setId) =>
					setInvalid((current) => (current?.setId === setId ? undefined : current))
				}
				unavailable={
					exercises.data !== undefined &&
					!exercises.isFetching &&
					!exercises.data.some(({ id }) => id === occurrence.exerciseId)
				}
				onDelete={() =>
					occurrence.sets.some(({ included }) => included)
						? setOverlay({ kind: "delete-exercise", occurrenceId: occurrence.clientId })
						: removeExercise(occurrence)
				}
				onSheet={(sheet) =>
					sheet === "attachments"
						? setMediaTarget({ kind: "occurrence", occurrenceId: occurrence.clientId })
						: setOverlay({ kind: sheet, occurrenceId: occurrence.clientId })
				}
				onCycle={() => {
					let targetId: string | undefined;
					change((draft) => {
						targetId = cycleWorkoutSuperset(draft, occurrence.clientId);
						return focusOccurrence(draft, targetId);
					});
					if (targetId !== undefined) {
						scrollToEditorTarget(`occurrence-${targetId}`);
					}
				}}
			/>
		);

	const notices = (
		<EditorNotices
			live={live}
			saved={saved}
			paused={paused}
			locked={locked}
			compact={compact}
			message={message}
			template={template}
			disabled={disabled}
			draft={editorDraft}
			snapshot={snapshot}
			exercises={exercises}
			onResume={togglePause}
			historical={historical}
			conflict={actions.conflict}
			onSave={() => actions.save()}
			unconfirmed={actions.unconfirmed}
			hasContext={context !== undefined}
			measurementError={measurement.error}
			onReload={() => setOverlay("reload")}
			onDiscard={() => setOverlay("discard")}
			onRetryMeasurements={measurement.retry}
			onRetryRequest={() => setMessage(undefined)}
			retryableRequest={prepareDraft !== undefined}
			onFlush={() => actions.run(controller.flush())}
			onRetryLoad={() => actions.run(controller.load())}
			onRetrySettings={() => actions.run(controller.refreshContext())}
			onSaveAgain={() => actions.releaseUnconfirmed(() => actions.save())}
			onAllowExactAlerts={() => actions.run(controller.allowExactAlerts())}
			onDiscardUnconfirmed={() => actions.releaseUnconfirmed(() => setOverlay("discard"))}
		/>
	);
	const states = (
		<EditorStates
			context={context}
			snapshot={snapshot}
			onStart={startEmpty}
			saved={saved !== undefined}
			requested={prepareDraft !== undefined}
			preparing={
				snapshot.status === "empty" &&
				prepareDraft !== undefined &&
				!request.requestHandled &&
				message === undefined &&
				!request.requestBlocked
			}
		/>
	);
	const cards = ready ? (
		<fieldset disabled={locked} className="grid min-w-0 gap-3 border-0 p-0">
			<ManagedAssetProvider
				assets={collectManagedAssetLocators(
					(exercises.data ?? []).map((exercise) => exercise.images?.[0]),
				)}
			>
				<MotionList className="grid gap-3">
					{occurrenceSegments(text, editorDraft).map((segment) =>
						segment.group === undefined ? (
							segment.occurrences.map((occurrence) => exerciseCard(occurrence, false))
						) : (
							<SupersetGroup
								name={segment.group.name}
								color={segment.group.color}
								count={segment.occurrences.length}
								key={`${segment.group.clientId}:${segment.occurrences[0]?.clientId}`}
							>
								{segment.occurrences.map((occurrence) => exerciseCard(occurrence, true))}
							</SupersetGroup>
						),
					)}
				</MotionList>
			</ManagedAssetProvider>
		</fieldset>
	) : null;
	const layout = {
		now,
		live,
		title,
		cards,
		locked,
		notices,
		template,
		historical,
		editorRoot,
		onOverlay: setOverlay,
		onOpenDetails: openDetails,
	};
	const finishLabel = live ? text("client.editor.finish") : text("common.action.save");
	return (
		<PluginScreenFrame
			hideTitle={ready}
			title={screenTitleText}
			floatingAction={
				ready && compact && (!live || hasDockTimers(editorDraft, now)) ? (
					<CompactDock
						live={live}
						locked={locked}
						draft={editorDraft}
						template={template}
						onOverlay={setOverlay}
						timerProps={timerProps}
						saveBlocked={saveBlocked}
						safeAreaBottom={safeAreaBottom}
						onJumpToSet={(setId) => {
							change((draft) => focusOccurrence(draft, progressTarget?.occurrence.clientId, setId));
							scrollToEditorTarget(`set-${setId}`);
						}}
					/>
				) : undefined
			}
			barActions={
				ready && compact ? (
					<CompactBarActions
						live={live}
						paused={paused}
						locked={locked}
						template={template}
						onOverlay={setOverlay}
						saveBlocked={saveBlocked}
						finishLabel={finishLabel}
						onTogglePause={togglePause}
						onOpenDetails={openDetails}
						menu={workoutMenuItems({
							text,
							live,
							locked,
							stopwatch,
							discardLabel,
							onOverlay: setOverlay,
							attachments: workoutAttachments,
							onLogMeasurement: measurement.log,
							onOpenWorkoutMedia: openWorkoutMedia,
							discardBlocked: disabled || uploading,
							onToggleStopwatch: toggleStopwatchRunning,
							measurementUnavailable: measurement.unavailable,
							stopwatchRunning: editorDraft.stopwatchStartedAt !== undefined,
							onResetStopwatch: () => change((draft) => resetStopwatch(draft).draft),
						})}
					/>
				) : undefined
			}
		>
			{ready && compact ? (
				<CompactEditor {...layout} context={context} draft={editorDraft} />
			) : null}
			{ready && !compact ? (
				<WideEditor
					{...layout}
					context={context}
					draft={editorDraft}
					timerProps={timerProps}
					measurement={measurement}
					finishLabel={finishLabel}
					saveBlocked={saveBlocked}
					discardLabel={discardLabel}
					onOpenWorkoutMedia={openWorkoutMedia}
					discardBlocked={disabled || uploading}
					workoutAttachments={workoutAttachments}
				/>
			) : null}
			{ready ? null : (
				<div ref={editorRoot} className="mx-auto grid w-full max-w-3xl gap-4 pb-16">
					{notices}
					{states}
				</div>
			)}
			{isActive ? (
				<UndoRemoval
					onUndo={undoRemoval}
					onDismiss={() => setRemoved(undefined)}
					removed={removed?.before.draftId === editorDraft?.draftId ? removed : undefined}
				/>
			) : null}
			{isActive ? (
				<EditorOverlays
					now={now}
					names={names}
					locked={locked}
					onClose={close}
					actions={actions}
					context={context}
					overlay={overlay}
					snapshot={snapshot}
					draft={editorDraft}
					disabled={disabled}
					onSaved={props.onSaved}
					mediaLabel={mediaLabel}
					controller={controller}
					measurement={measurement}
					mediaTarget={mediaTarget}
					saveBlocked={saveBlocked}
					exercises={exercises.data}
					scrollTo={scrollToEditorTarget}
					onReloaded={request.markStarted}
					onDiscardAndLeave={discardAndLeave}
					detailsTriggerRef={detailsTriggerRef}
					existingGuard={request.existingGuard}
					requestBlocked={request.requestBlocked}
					requestHandled={request.requestHandled}
					onFinishRequest={request.finishRequest}
					onCloseMedia={() => setMediaTarget(undefined)}
				/>
			) : null}
		</PluginScreenFrame>
	);
}
