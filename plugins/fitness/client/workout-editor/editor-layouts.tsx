import { useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";
import type { Text } from "@ryot-io/plugin-client-sdk/react";
import { useFormatters } from "@ryot-io/plugin-client-sdk/react";
import {
	ActionDock,
	Badge,
	Button,
	MenuButton,
	RowGroup,
	ScreenBarButton,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { type ComponentProps, type ReactNode, useRef } from "react";

import type { WorkoutEditorDraft } from "../../shared/workout-editor-draft";
import { useAccountTimeZone } from "../account-time-zone";
import { useFitnessMessages } from "../messages";
import { clockTime } from "./clock";
import { EditorNotices } from "./editor-notices";
import { ExerciseCards } from "./exercise-cards";
import { DockTimers, RailTimers } from "./session-timers";
import { EditorStats } from "./summary";
import type { EditorModel, LoadedEditorProps } from "./use-editor-model";
import type { EditorOverlay } from "./use-editor-overlays";
import { workoutMenuItems } from "./workout-menu";

type DraftProps = { readonly editor: EditorModel; readonly draft: WorkoutEditorDraft };

export function CompactDock({ draft, editor }: DraftProps) {
	const text = useFitnessMessages();
	const { safeAreaBottom } = useRyotViewport();
	const { status, overlays } = editor;
	return (
		<ActionDock
			safeAreaBottom={safeAreaBottom}
			label={status.live ? text("client.editor.timers") : text("client.editor.editor-actions")}
		>
			{status.live ? (
				<DockTimers draft={draft} editor={editor} />
			) : (
				<div className="flex items-center gap-2">
					<Button
						variant="secondary"
						disabled={status.locked}
						onClick={() => overlays.open("picker")}
					>
						<AppIcon name="plus" />
						{text("client.editor.exercise")}
					</Button>
					<span className="flex-1" />
					<Button disabled={status.saveBlocked} onClick={() => overlays.open("finish")}>
						{status.template
							? text("client.editor.save-template")
							: text("client.editor.save-changes")}
					</Button>
				</div>
			)}
		</ActionDock>
	);
}

export function CompactBarActions({ draft, editor }: DraftProps) {
	const text = useFitnessMessages();
	const { clock, status, overlays } = editor;
	const actionsTrigger = useRef<HTMLButtonElement>(null);
	return (
		<>
			{status.live ? (
				<ScreenBarButton
					disabled={status.locked}
					onClick={clock.togglePause}
					label={
						status.paused ? text("client.home.draft-live-resume") : text("client.editor.pause")
					}
				>
					<AppIcon size="lg" name={status.paused ? "play" : "pause"} />
				</ScreenBarButton>
			) : null}
			<MenuButton
				trigger="bar"
				triggerRef={actionsTrigger}
				label={text("client.editor.actions")}
				items={[
					{
						key: "details",
						onSelect: () => overlays.openDetails(actionsTrigger.current),
						label: status.template
							? text("client.wsheets.template-details")
							: text("client.wsheets.workout-details"),
					},
					...workoutMenuItems(text, editor, draft),
				]}
			/>
			<Button
				size="sm"
				className="ml-1"
				disabled={status.saveBlocked}
				onClick={() => overlays.open("finish")}
			>
				{status.live ? text("client.editor.finish") : text("common.action.save")}
			</Button>
		</>
	);
}

export function CompactEditor(props: LoadedEditorProps) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const timeZone = useAccountTimeZone();
	const { draft, editor, context } = props;
	const { status, overlays, editorRoot } = editor;
	const { title } = editor.heading;
	return (
		<div ref={editorRoot} className="grid gap-4 pb-44">
			<header className="grid gap-3">
				<h1 className="text-heading font-semibold text-balance">
					<button
						type="button"
						className="text-left [overflow-wrap:anywhere]"
						onClick={(event) => overlays.openDetails(event.currentTarget)}
						aria-label={text("client.editor.edit-details", {
							title,
							kind: status.template ? "template" : "workout",
						})}
					>
						{title}
					</button>
				</h1>
				{status.live ? (
					<p className="-mt-2.5 text-label text-text-muted">
						{clockTime(formatters, draft.startedAt, timeZone) === undefined
							? text("client.editor.started-now")
							: text("client.home.draft-started", {
									time: clockTime(formatters, draft.startedAt, timeZone) ?? "",
								})}
					</p>
				) : null}
				<EditorStats
					compact
					draft={draft}
					showActiveTime
					now={editor.clock.now}
					imperial={context.settings.unitSystem === "imperial"}
				/>
			</header>
			<EditorNotices editor={editor} />
			<ExerciseCards {...props} />
			<Button
				width="full"
				variant="secondary"
				disabled={status.locked}
				onClick={() => overlays.open("picker")}
			>
				<AppIcon name="plus" />
				{text("client.editor.add-exercises")}
			</Button>
			<p className="text-center text-label text-text-muted">
				{status.live ? text("client.editor.footnote-live") : null}
				{status.historical ? text("client.editor.footnote-historical") : null}
				{status.template ? text("client.editor.footnote-template") : null}
			</p>
		</div>
	);
}

export function WideEditor(props: LoadedEditorProps) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const timeZone = useAccountTimeZone();
	const { draft, editor, context } = props;
	const { status, overlays, editorRoot } = editor;
	const { title } = editor.heading;
	const attachments = draft.images.length + draft.videos.length;
	const { setTrigger, trigger: _trigger, ...measurement } = editor.measurement;
	const toolbarButton = (
		overlay: EditorOverlay,
		icon: ComponentProps<typeof AppIcon>["name"],
		label: string,
		extra: { readonly primary?: boolean; readonly ariaLabel?: string } = {},
	) => (
		<Button
			size="sm"
			disabled={status.locked}
			aria-label={extra.ariaLabel}
			onClick={() => overlays.open(overlay)}
			variant={extra.primary === true ? "primary" : "ghost"}
		>
			<AppIcon name={icon} />
			{label}
		</Button>
	);
	return (
		<div
			ref={editorRoot}
			className="mx-auto grid w-full max-w-[72rem] grid-cols-[minmax(0,1fr)_20rem] items-start gap-7 pb-16"
		>
			<div className="grid min-w-0 gap-4">
				<header className="grid gap-3.5">
					<div className="flex items-start gap-3">
						<h1 className="min-w-0 flex-1 font-display text-title text-balance [overflow-wrap:anywhere]">
							{title}
						</h1>
						<Button
							size="sm"
							variant="ghost"
							disabled={status.locked}
							onClick={(event) => overlays.openDetails(event.currentTarget)}
						>
							<AppIcon name="pencil" />
							{text("client.editor.details")}
						</Button>
					</div>
					<EditorStats
						draft={draft}
						compact={false}
						now={editor.clock.now}
						showActiveTime={!status.live}
						imperial={context.settings.unitSystem === "imperial"}
					/>
				</header>
				<EditorNotices editor={editor} />
				<div className="flex flex-wrap gap-1">
					{toolbarButton("picker", "plus", text("client.editor.add-exercises"), { primary: true })}
					{toolbarButton("reorder", "arrow-up-down", text("client.editor.reorder"))}
					{toolbarButton("supersets", "link", text("property.supersets"))}
					{toolbarButton("bulk-delete", "trash-2", text("client.editor.delete-ellipsis"), {
						ariaLabel: text("client.editor.delete-sets"),
					})}
				</div>
				<ExerciseCards {...props} />
			</div>
			<aside className="sticky top-5 grid gap-3" aria-label={text("client.workout.session")}>
				{status.live ? (
					<RailTimers
						draft={draft}
						editor={editor}
						startedAt={clockTime(formatters, draft.startedAt, timeZone)}
					/>
				) : null}
				<RowGroup>
					{status.live ? (
						<RailButton
							icon="ruler"
							ref={setTrigger}
							onClick={measurement.log}
							label={text("client.measurements.log")}
							aria-label={text("client.measurements.log")}
							disabled={status.locked || measurement.unavailable}
							trailing={
								<span className="text-label text-text-muted">
									{measurement.error
										? text("client.editor.measurement-load-failed")
										: text("client.editor.saves-separately")}
								</span>
							}
						/>
					) : null}
					<RailButton
						icon="image"
						label={text("client.media.attachments")}
						onClick={() => overlays.openMedia({ kind: "workout" })}
						trailing={<Badge variant="neutral">{attachments}</Badge>}
						aria-label={text("client.editor.attachments-count", { count: attachments })}
					/>
					{status.live ? (
						<RailButton
							icon="sliders-horizontal"
							label={text("client.editor.preferences")}
							onClick={() => overlays.open("preferences")}
							trailing={<AppIcon name="chevron-right" className="text-text-muted" />}
						/>
					) : null}
				</RowGroup>
				{status.live && measurement.error ? (
					<Button size="sm" variant="secondary" onClick={measurement.retry}>
						{text("common.action.try-again")}
					</Button>
				) : null}
				<Button
					size="lg"
					width="full"
					disabled={status.saveBlocked}
					onClick={() => overlays.open("finish")}
				>
					{status.live ? text("client.editor.finish") : text("common.action.save")}
				</Button>
				<Button
					size="sm"
					variant="dangerGhost"
					disabled={status.discardBlocked}
					onClick={() => overlays.open("discard")}
				>
					{status.live
						? text("client.overlays.discard-workout")
						: text("client.overlays.discard-changes")}
				</Button>
			</aside>
		</div>
	);
}

function RailButton(
	props: Omit<ComponentProps<"button">, "children"> & {
		readonly label: Text;
		readonly trailing: ReactNode;
		readonly icon: ComponentProps<typeof AppIcon>["name"];
	},
) {
	const { icon, label, trailing, ...button } = props;
	return (
		<button
			type="button"
			{...button}
			className="flex min-h-12 w-full items-center gap-3 px-3.5 py-2 text-left hover:bg-hover disabled:opacity-50"
		>
			<AppIcon name={icon} className="shrink-0 text-text-muted" />
			<span className="flex-1 text-body font-medium">{label}</span>
			{trailing}
		</button>
	);
}
