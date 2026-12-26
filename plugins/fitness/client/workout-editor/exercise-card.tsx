import { createUuid, useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";
import { AssetArtWell, useFormatters, useT } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Card,
	Collapse,
	formatClock,
	IconButton,
	MenuButton,
	Notice,
	Skeleton,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { useState } from "react";

import type { WorkoutEditorOccurrence, WorkoutEditorSet } from "../../shared/workout-editor-draft";
import type { WorkoutSetLot } from "../../shared/workout-set";
import { useFitnessMessages } from "../messages";
import { joinMeta } from "../workout/format";
import { cycleWorkoutSuperset, editSet, newWorkoutSet, workoutProgressTarget } from "./actions";
import {
	focusOccurrence,
	isTemplateDraft,
	resolveSetRestTime,
	updateOccurrence,
} from "./draft-ops";
import { usePreviousSets } from "./previous-sets";
import { SetGrid } from "./set-grid";
import { SetSheet } from "./set-sheet";
import type { LoadedEditorProps } from "./use-editor-model";

export type ExerciseSheet = "notes" | "history" | "replace" | "defaults" | "attachments";

export function ExerciseCard(
	props: LoadedEditorProps & {
		readonly grouped: boolean;
		readonly occurrence: WorkoutEditorOccurrence;
	},
) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const t = useT();
	const list = formatters.list();
	const { editor, context, occurrence, draft: editorDraft } = props;
	const { status, actions, overlays, exercises } = editor;
	const { compact } = useRyotViewport();
	const exercise = exercises.find(occurrence.exerciseId);
	const picked = exercises.findPicked(occurrence.exerciseId);
	const unavailable = exercises.isUnavailable(occurrence.exerciseId);
	const loading = exercise === undefined && picked === undefined && !unavailable;
	const disabled = status.disabled || (exercise === undefined && picked === undefined);
	const template = isTemplateDraft(editorDraft);
	const change = (transform: (occurrence: WorkoutEditorOccurrence) => WorkoutEditorOccurrence) =>
		actions.change((draft) => updateOccurrence(draft, occurrence.clientId, transform));
	const patchSet = (id: string, transform: (set: WorkoutEditorSet) => WorkoutEditorSet) =>
		actions.change((draft) => editSet(draft, occurrence.clientId, id, transform));
	const previous = usePreviousSets(editorDraft, occurrence);
	const [openSetId, setOpenSetId] = useState<string>();
	const openSet = occurrence.sets.find(({ clientId }) => clientId === openSetId);
	const restFor = (set: Pick<WorkoutEditorSet, "setLot" | "restChoice">) =>
		resolveSetRestTime(set, context.settings, exercise?.overrides ?? {});
	const inheritedRestFor = (setLot: WorkoutSetLot) =>
		restFor({ setLot, restChoice: { kind: "inherited" } });
	const normalRest = inheritedRestFor("normal");
	const name =
		exercise?.name ??
		picked?.name ??
		text(loading ? "client.editor.exercise" : "client.overlays.exercise-unavailable");
	const attachments = occurrence.images.length + occurrence.videos.length;
	const note = occurrence.notes.join("\n").trim();
	const done = occurrence.sets.filter(({ included }) => included).length;
	let progressTone = "text-text-muted";
	if (!template && done > 0) {
		progressTone = done === occurrence.sets.length ? "text-success" : "text-info";
	}
	const progress = template
		? text("client.card.planned", { count: occurrence.sets.length })
		: text("client.card.done", { done, total: occurrence.sets.length });
	const toggleCollapsed = () => change((item) => ({ ...item, isCollapsed: !item.isCollapsed }));
	const confirm = (set: WorkoutEditorSet, manual: boolean) =>
		actions.confirm(occurrence, set, manual);
	const setChanged = (setId: string) =>
		actions.setInvalid((current) => (current?.setId === setId ? undefined : current));
	const openSheet = (kind: "reorder" | "supersets" | Exclude<ExerciseSheet, "attachments">) =>
		overlays.open({ kind, occurrenceId: occurrence.clientId });
	const remove = () => {
		if (done > 0) {
			overlays.open({ kind: "delete-exercise", occurrenceId: occurrence.clientId });
		} else {
			editor.removal.remove(occurrence);
		}
	};
	const cycle = () => {
		let targetId: string | undefined;
		actions.change((draft) => {
			targetId = cycleWorkoutSuperset(draft, occurrence.clientId);
			return focusOccurrence(draft, targetId);
		});
		if (targetId !== undefined) {
			editor.scrollTo(`occurrence-${targetId}`);
		}
	};
	const meta = [
		exercise && list.format(exercise.equipment.map(({ name: equipment }) => equipment)),
		exercise && list.format(exercise.targets.map(({ name: target }) => target)),
		progress,
		attachments > 0 ? text("client.card.attachments", { count: attachments }) : undefined,
	].filter((part) => part !== undefined && part !== "");
	if (unavailable) {
		return (
			<Card
				tabIndex={-1}
				role="region"
				padding="none"
				aria-label={name}
				className="grid scroll-mt-6 gap-3 p-3"
				id={`occurrence-${occurrence.clientId}`}
			>
				<div className="flex items-center gap-2.5">
					<AssetArtWell monogram="?" asset={undefined} className="size-10 shrink-0" />
					<div className="min-w-0 flex-1">
						<h2 className="text-body font-semibold">{name}</h2>
						<p className="text-label text-text-muted">{text("client.card.removed")}</p>
					</div>
				</div>
				<Notice
					tone="danger"
					icon={<AppIcon name="circle-alert" />}
					action={
						<Button size="sm" onClick={remove} variant="dangerGhost" disabled={status.disabled}>
							{text("client.card.remove-from-workout")}
						</Button>
					}
				>
					{text("client.card.blocked", { count: occurrence.sets.length })}
				</Notice>
			</Card>
		);
	}
	return (
		<Card
			tabIndex={-1}
			role="region"
			padding="none"
			aria-label={name}
			id={`occurrence-${occurrence.clientId}`}
			className="grid scroll-mt-6 gap-2 px-2.5 pt-3 pb-1.5 outline-none"
		>
			<div className="flex items-start gap-2.5 px-1">
				<AssetArtWell
					monogram={name}
					asset={(exercise ?? picked)?.images?.[0]}
					className={compact ? "size-10 shrink-0" : "size-11 shrink-0"}
				/>
				<div className="min-w-0 flex-1">
					<h2 className="text-body leading-5 font-semibold">
						<button
							type="button"
							onClick={toggleCollapsed}
							aria-expanded={!occurrence.isCollapsed}
							className="text-left [overflow-wrap:anywhere]"
						>
							{loading ? <Skeleton className="h-5 w-36 rounded-sm" /> : name}
						</button>
					</h2>
					{meta.length === 0 ? null : (
						<p className="mt-0.5 text-label text-text-muted">{joinMeta(t, meta)}</p>
					)}
				</div>
				{!compact && !template ? (
					<Button size="sm" variant="ghost" onClick={() => openSheet("history")}>
						<AppIcon name="history" />
						{text("client.history.title")}
					</Button>
				) : null}
				<IconButton
					size="sm"
					onClick={toggleCollapsed}
					disabled={status.disabled}
					aria-expanded={!occurrence.isCollapsed}
					label={text(
						occurrence.isCollapsed ? "client.workouts.expand" : "client.workouts.collapse",
						{ name },
					)}
				>
					<AppIcon
						size="lg"
						name="chevron-up"
						className={clsx(
							"transition-transform duration-200 motion-reduce:transition-none",
							progressTone,
							occurrence.isCollapsed && "rotate-180",
						)}
					/>
				</IconButton>
				<MenuButton
					label={text("client.card.actions", { name })}
					items={[
						...(compact && !template
							? [
									{
										key: "history",
										label: text("client.history.title"),
										onSelect: () => openSheet("history"),
									},
								]
							: []),
						{ key: "notes", label: text("client.card.notes"), onSelect: () => openSheet("notes") },
						{
							key: "attachments",
							label: text("client.editor.attachments-count", { count: attachments }),
							onSelect: () =>
								overlays.openMedia({ kind: "occurrence", occurrenceId: occurrence.clientId }),
						},
						{
							disabled,
							key: "defaults",
							label: text("client.card.defaults"),
							onSelect: () => openSheet("defaults"),
						},
						...(props.grouped
							? [{ key: "cycle", onSelect: cycle, label: text("client.card.cycle") }]
							: []),
						{
							key: "replace",
							label: text("client.card.replace"),
							onSelect: () => openSheet("replace"),
							disabled: status.disabled || !context.pro,
						},
						{
							key: "reorder",
							disabled: status.disabled,
							label: text("client.card.reorder"),
							onSelect: () => openSheet("reorder"),
						},
						{
							key: "superset",
							disabled: status.disabled,
							onSelect: () => openSheet("supersets"),
							label: props.grouped
								? text("client.card.edit-superset")
								: text("client.supersets.create"),
						},
						{
							key: "remove",
							onSelect: remove,
							destructive: true,
							disabled: status.disabled,
							label: text("client.card.remove"),
						},
					]}
				/>
			</div>
			<Collapse open={!occurrence.isCollapsed}>
				<div className="grid gap-2">
					<Collapse open={note !== ""}>
						{note === "" ? null : (
							<button
								type="button"
								onClick={() => openSheet("notes")}
								className="mx-1 flex items-start gap-2 rounded-md bg-surface-2 px-2.5 py-2 text-left text-label text-text-muted"
							>
								<AppIcon size="sm" name="sticky-note" className="mt-0.5 shrink-0" />
								<span className="min-w-0 whitespace-pre-line [overflow-wrap:anywhere]">{note}</span>
							</button>
						)}
					</Collapse>
					<SetGrid
						compact={compact}
						draft={editorDraft}
						previous={previous}
						disabled={disabled}
						now={editor.clock.now}
						occurrence={occurrence}
						invalid={actions.invalid}
						onStart={(set) => confirm(set, false)}
						onComplete={(set) => confirm(set, true)}
						onOpenSet={(set) => setOpenSetId(set.clientId)}
						onCopyPrevious={(set) => actions.copyPrevious(occurrence, set)}
						currentSetId={workoutProgressTarget(editorDraft)?.set.clientId}
						countdownEnabled={actions.local?.startTimerForDurationExercises ?? false}
						onChange={(id, transform) => {
							setChanged(id);
							patchSet(id, transform);
						}}
						restSeconds={(set) => {
							const rest = restFor(set);
							return rest.kind === "resolved" ? rest.seconds : undefined;
						}}
					/>
					<div className="flex items-center gap-1">
						<Button
							size="sm"
							variant="ghost"
							disabled={disabled}
							onClick={() => {
								const setId = createUuid();
								const added = change((item) => {
									const last = item.sets.at(-1);
									return {
										...item,
										sets: [
											...item.sets,
											{
												...newWorkoutSet(setId, item.exerciseKind, last),
												included: editorDraft.mode.kind === "historical",
												setLot:
													last === undefined || last.setLot === "warm_up" ? "normal" : last.setLot,
											},
										],
									};
								});
								if (added) {
									actions.feedback("add-set");
									editor.scrollTo(`set-${setId}`);
								}
							}}
						>
							<AppIcon name="plus" />
							{text("client.card.add-set")}
						</Button>
						<Collapse open={note === ""}>
							<Button size="sm" variant="ghost" onClick={() => openSheet("notes")}>
								<AppIcon name="pencil" />
								{text("property.note")}
							</Button>
						</Collapse>
						<span className="flex-1" />
						{normalRest.kind === "resolved" ? (
							<span className="pr-2 text-label text-text-muted tabular-nums">
								{text("client.card.rest", { time: formatClock(normalRest.seconds) })}
							</span>
						) : null}
					</div>
				</div>
			</Collapse>
			{openSet === undefined ? null : (
				<SetSheet
					set={openSet}
					pro={context.pro}
					key="set-options"
					exerciseName={name}
					draft={editorDraft}
					disabled={disabled}
					occurrence={occurrence}
					onClose={() => setOpenSetId(undefined)}
					previous={previous.get(openSet.clientId)}
					onCopyPrevious={() => {
						actions.copyPrevious(occurrence, openSet);
						setOpenSetId(undefined);
					}}
					onChange={(transform) => {
						setChanged(openSet.clientId);
						patchSet(openSet.clientId, transform);
					}}
					inheritedRestSeconds={(() => {
						const rest = inheritedRestFor(openSet.setLot);
						return rest.kind === "resolved" ? rest.seconds : 0;
					})()}
					onDelete={() => {
						const deleted = change((item) =>
							item.sets.some(({ clientId }) => clientId === openSet.clientId)
								? {
										...item,
										sets: item.sets.filter(({ clientId }) => clientId !== openSet.clientId),
									}
								: item,
						);
						if (deleted) {
							actions.feedback("delete-set");
						}
						setOpenSetId(undefined);
					}}
				/>
			)}
		</Card>
	);
}
