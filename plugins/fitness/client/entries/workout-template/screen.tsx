import { usePluginLocation, useRyotViewport } from "@ryot-app/plugin-client-sdk/plugin";
import {
	AssetArtWell,
	collectManagedAssetLocators,
	ManagedAssetProvider,
	useDisplayText,
	useFormatters,
	useHostScreen,
	useRyot,
	useRyotQuery,
} from "@ryot-app/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-app/plugin-client-sdk/screen";
import { Button, Card, formatClock, StatusMessage } from "@ryot-app/plugin-ui-sdk";
import clsx from "clsx";
import { useState } from "react";

import { supersetColor } from "../../../shared/superset-colors";
import type { TemplateOccurrenceProperties } from "../../../shared/workout-editor-properties";
import { fitnessRoute } from "../../../shared/workout-editor-routes";
import { durationDisplayUnit } from "../../../shared/workout-units";
import { DeleteFitnessEntity } from "../../entity-delete";
import { supersetColorVariable, supersetName } from "../../group-colors";
import { HeaderActionsMenu } from "../../header-actions-menu";
import { WorkoutMediaViewer } from "../../media-viewer";
import { useFitnessMessageBuilder, useFitnessMessages } from "../../messages";
import { setLabels, setLots } from "../../set-lots";
import { workoutEditorContextQuery } from "../../workout-editor/context-query";
import { type TemplateExercise, templateQuery } from "../../workout-template/queries";
import { formatExerciseMeta, formatSetMain } from "../../workout/format";

export default function WorkoutTemplatePage() {
	const location = usePluginLocation();
	return location.kind === "entity" ? <TemplateDetails entityId={location.entityId} /> : null;
}

function PlannedExercise(props: {
	readonly compact: boolean;
	readonly imperial: boolean;
	readonly exercise: undefined | TemplateExercise;
	readonly occurrence: TemplateOccurrenceProperties;
	readonly group: undefined | { readonly name: string; readonly color: string };
}) {
	const displayText = useDisplayText();
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const { exercise, occurrence } = props;
	const name = exercise?.name ?? text("client.template.exercise-unavailable");
	const notes = occurrence.notes.join("\n").trim();
	const meta = exercise === undefined ? "" : formatExerciseMeta(exercise);
	const labels = setLabels(occurrence.sets.map(({ setLot }) => setLot));
	return (
		<Card
			padding="none"
			className="min-w-0 overflow-hidden"
			groupColor={props.group === undefined ? undefined : supersetColor(props.group.color)}
		>
			<div className="flex items-start gap-3 px-4 pt-4 pb-3">
				<AssetArtWell
					monogram={name}
					asset={exercise?.images?.[0]}
					className={clsx("shrink-0", props.compact ? "size-11" : "size-14")}
				/>
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<h3 className="text-[16px] font-semibold text-text wrap-anywhere">{name}</h3>
					<p className="text-[13px] text-text-muted">
						{meta}
						{props.group === undefined ? null : (
							<span
								className="font-semibold"
								style={{ color: supersetColorVariable(props.group.color) }}
							>
								{meta === "" ? "" : " · "}
								{props.group.name}
							</span>
						)}
					</p>
				</div>
			</div>
			{notes === "" ? null : (
				<p className="mx-4 mb-3 rounded-md bg-surface-2 px-3 py-2 text-[14px] whitespace-pre-wrap text-text-muted">
					{notes}
				</p>
			)}
			{occurrence.sets.length === 0 ? (
				<p className="border-t border-border px-4 py-2.5 text-[14px] text-text-muted">
					{text("client.template.no-sets")}
				</p>
			) : (
				<ol aria-label={text("client.template.planned-sets", { name })}>
					{occurrence.sets.map((set, index) => {
						const lot = setLots[set.setLot];
						return (
							<li
								key={set.setOrder}
								className="grid grid-cols-[2rem_minmax(0,1fr)] items-baseline gap-x-2 border-t border-border px-4 py-2.5 text-[15px]"
							>
								<span className={clsx("text-[13px] font-semibold", lot.tone ?? "text-text-muted")}>
									{labels[index]}
								</span>
								<span className="text-text">
									{formatSetMain(
										formatters,
										text,
										exercise?.exerciseKind ?? null,
										{
											reps: set.reps ?? null,
											weight: set.weight ?? null,
											distance: set.distance ?? null,
											duration: set.duration ?? null,
										},
										props.imperial,
										durationDisplayUnit(exercise?.overrides.defaultDurationUnit),
									) || text("client.template.no-measurements")}
									<span className="text-[13px] text-text-muted">
										{set.restTime == null
											? ""
											: ` · ${text("client.template.planned-rest", { time: formatClock(set.restTime) })}`}
										{set.rpe == null ? "" : ` · ${text("client.template.rpe", { rpe: set.rpe })}`}
									</span>
								</span>
								{set.note ? (
									<p className="col-start-2 text-[13px] text-text-muted italic">
										{text("client.exercise.notes.quote", { note: set.note })}
									</p>
								) : null}
							</li>
						);
					})}
				</ol>
			)}
			<WorkoutMediaViewer
				label={displayText(name)}
				images={occurrence.images ?? []}
				videos={occurrence.videos ?? []}
			/>
		</Card>
	);
}

function TemplateDetails(props: { readonly entityId: string }) {
	const displayText = useDisplayText();
	const text = useFitnessMessages();
	const message = useFitnessMessageBuilder();
	const client = useRyot();
	const { compact } = useRyotViewport();
	const source = useRyotQuery(templateQuery, props.entityId);
	const context = useRyotQuery(workoutEditorContextQuery, undefined);
	const template = source.data?.kind === "ready" ? source.data : undefined;
	const [dialog, setDialog] = useState<"delete">();
	const openScreen = useHostScreen();
	const imperial = context.data?.settings.unitSystem === "imperial";
	const action = (kind: "edit" | "start") =>
		client.navigation.push(
			fitnessRoute(`/templates/${encodeURIComponent(props.entityId)}/${kind}`),
		);
	if (source.isError || context.isError) {
		return (
			<PluginScreenFrame title={message("client.template.title")}>
				<StatusMessage tone="error">{text("client.template.load-failed")}</StatusMessage>
				<Button
					onClick={() => {
						source.refetch();
						context.refetch();
					}}
				>
					{text("client.template.retry")}
				</Button>
			</PluginScreenFrame>
		);
	}
	if (source.data?.kind === "blocked") {
		return (
			<PluginScreenFrame title={message("client.template.title")}>
				<StatusMessage tone="error">{text("client.template.blocked")}</StatusMessage>
				<Button onClick={source.refetch}>{text("client.template.retry")}</Button>
			</PluginScreenFrame>
		);
	}
	if (template === undefined || context.data === undefined) {
		return (
			<PluginScreenFrame title={message("client.template.title")}>
				<StatusMessage tone="pending">{text("client.template.loading")}</StatusMessage>
			</PluginScreenFrame>
		);
	}
	const { plan, entity, exercises } = template;
	const names = new Map<number, string>();
	for (const occurrence of plan.exercises) {
		const index = plan.supersets?.findIndex(({ exercises: orders }) =>
			orders.includes(occurrence.exerciseOrder),
		);
		if (index !== undefined && index !== -1 && !names.has(index)) {
			names.set(index, supersetName(text, names.size));
		}
	}
	const plannedSets = plan.exercises.reduce((total, { sets }) => total + sets.length, 0);
	return (
		<PluginScreenFrame hideTitle title={entity.name}>
			<ManagedAssetProvider
				assets={collectManagedAssetLocators(exercises.map((exercise) => exercise.images?.[0]))}
			>
				<div className="mx-auto flex w-full max-w-5xl flex-col gap-6 font-ui">
					<header
						className={clsx(
							"flex gap-4",
							compact ? "flex-col" : "flex-row flex-wrap items-end justify-between",
						)}
					>
						<div className="flex min-w-0 flex-col gap-2">
							<span className="text-[13px] font-semibold tracking-wide text-accent-text uppercase">
								{text("client.template.title")}
							</span>
							<h1
								className={clsx(
									"font-display font-semibold text-text wrap-anywhere",
									compact ? "text-[34px] leading-tight" : "text-5xl leading-none",
								)}
							>
								{entity.name}
							</h1>
						</div>
						<div className={clsx("flex gap-2", compact && "w-full")}>
							<Button onClick={() => action("start")} className={clsx(compact && "flex-1")}>
								{text("client.workouts.start")}
							</Button>
							<Button variant="secondary" onClick={() => action("edit")}>
								{text("client.template.edit", { pro: context.data.pro ? "yes" : "no" })}
							</Button>
							<HeaderActionsMenu
								entityId={props.entityId}
								label={text("client.template.more-actions")}
								items={[
									{
										key: "collections",
										label: text("client.exercise.add-to-collection"),
										onSelect: () =>
											openScreen(client.screens.addToCollection({ entityId: props.entityId })),
									},
									{
										key: "delete",
										destructive: true,
										onSelect: () => setDialog("delete"),
										label: text("client.template.delete"),
									},
								]}
							/>
							{dialog === "delete" ? (
								<DeleteFitnessEntity
									kind="template"
									name={entity.name}
									entityId={props.entityId}
									onClose={() => setDialog(undefined)}
								/>
							) : null}
						</div>
					</header>
					<section
						aria-label={text("client.workouts.summary.label")}
						className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border-card bg-border"
					>
						{[
							{ value: plan.exercises.length, label: text("property.exercises") },
							{ value: plannedSets, label: text("client.editor.stat.planned-sets") },
						].map((stat) => (
							<div key={stat.label} className="flex flex-col gap-1 bg-surface p-4">
								<span className="text-[13px] text-text-muted">{stat.label}</span>
								<span
									className={clsx(
										"leading-tight font-semibold text-text tabular-nums",
										compact ? "text-xl" : "text-[28px]",
									)}
								>
									{stat.value}
								</span>
							</div>
						))}
					</section>
					{plan.comment ? (
						<Card className="text-[15px] whitespace-pre-wrap text-text">{plan.comment}</Card>
					) : null}
					<WorkoutMediaViewer
						images={plan.images ?? []}
						videos={plan.videos ?? []}
						label={displayText(entity.name)}
					/>
					<section
						className="flex flex-col gap-4"
						aria-label={text("client.template.planned-exercises")}
					>
						<div className="flex items-baseline justify-between">
							<h2 className="font-display text-[22px] font-semibold text-text">
								{text("property.exercises")}
							</h2>
							<span className="text-[14px] text-text-muted">
								{text("client.template.totals", {
									sets: plannedSets,
									exercises: plan.exercises.length,
								})}
							</span>
						</div>
						<div className={clsx("grid items-start gap-4", !compact && "grid-cols-2")}>
							{plan.exercises.map((occurrence) => {
								const exercise = exercises.find(({ id }) => id === occurrence.exerciseId);
								const groupIndex = plan.supersets?.findIndex(({ exercises: orders }) =>
									orders.includes(occurrence.exerciseOrder),
								);
								const group = groupIndex === undefined ? undefined : plan.supersets?.[groupIndex];
								return (
									<PlannedExercise
										compact={compact}
										imperial={imperial}
										exercise={exercise}
										occurrence={occurrence}
										key={occurrence.exerciseOrder}
										group={
											group === undefined
												? undefined
												: {
														color: group.color,
														name: names.get(groupIndex ?? -1) ?? text("client.superset.fallback"),
													}
										}
									/>
								);
							})}
						</div>
					</section>
				</div>
			</ManagedAssetProvider>
		</PluginScreenFrame>
	);
}
