import { usePluginLocation, useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";
import {
	AssetArtWell,
	collectManagedAssetLocators,
	ManagedAssetProvider,
	useDisplayText,
	useFormatters,
	useHostScreen,
	useRyot,
	useRyotQuery,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import { Button, Card, DetailHeader, formatClock, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import clsx from "clsx";
import { Fragment, useState } from "react";

import type { TemplateOccurrenceProperties } from "../../../shared/workout-editor-properties";
import { fitnessRoute } from "../../../shared/workout-editor-routes";
import { durationDisplayUnit } from "../../../shared/workout-units";
import { DeleteFitnessEntity } from "../../entity-delete";
import { supersetName } from "../../group-colors";
import { HeaderActionsMenu } from "../../header-actions-menu";
import { WorkoutMediaViewer } from "../../media-viewer";
import { useFitnessMessageBuilder, useFitnessMessages } from "../../messages";
import { setLabels, setLots } from "../../set-lots";
import { SupersetRail } from "../../superset-rail";
import { workoutEditorContextQuery } from "../../workout-editor/context-query";
import { type TemplateExercise, templateQuery } from "../../workout-template/queries";
import { formatExerciseMeta, formatSetMain, joinMeta } from "../../workout/format";

export default function WorkoutTemplatePage() {
	const location = usePluginLocation();
	return location.kind === "entity" ? <TemplateDetails entityId={location.entityId} /> : null;
}

function PlannedExercise(props: {
	readonly compact: boolean;
	readonly imperial: boolean;
	readonly exercise: undefined | TemplateExercise;
	readonly occurrence: TemplateOccurrenceProperties;
}) {
	const displayText = useDisplayText();
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const t = useT();
	const { exercise, occurrence } = props;
	const name = exercise?.name ?? text("client.template.exercise-unavailable");
	const notes = occurrence.notes.join("\n").trim();
	const meta = exercise === undefined ? "" : formatExerciseMeta(t, exercise);
	const labels = setLabels(occurrence.sets.map(({ setLot }) => setLot));
	return (
		<Card padding="none" className="min-w-0 overflow-hidden">
			<div className="flex items-start gap-3 px-4 pt-4 pb-3">
				<AssetArtWell
					monogram={name}
					asset={exercise?.images?.[0]}
					className={clsx("shrink-0", props.compact ? "size-11" : "size-14")}
				/>
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<h3 className="text-body font-semibold text-text wrap-anywhere">{name}</h3>
					{meta === "" ? null : <p className="text-label text-text-muted">{meta}</p>}
				</div>
			</div>
			{notes === "" ? null : (
				<p className="mx-4 mb-3 rounded-md bg-surface-2 px-3 py-2 text-body whitespace-pre-wrap text-text-muted">
					{notes}
				</p>
			)}
			{occurrence.sets.length === 0 ? (
				<p className="border-t border-border px-4 py-2.5 text-body text-text-muted">
					{text("client.template.no-sets")}
				</p>
			) : (
				<ol aria-label={text("client.template.planned-sets", { name })}>
					{occurrence.sets.map((set, index) => {
						const lot = setLots[set.setLot];
						const secondary = joinMeta(t, [
							set.restTime == null
								? null
								: text("client.template.planned-rest", { time: formatClock(set.restTime) }),
							set.rpe == null ? null : text("client.template.rpe", { rpe: set.rpe }),
						]);
						return (
							<li
								key={set.setOrder}
								className="grid grid-cols-[2rem_minmax(0,1fr)] items-baseline gap-x-2 border-t border-border px-4 py-2.5 text-body"
							>
								<span className={clsx("text-label font-semibold", lot.tone ?? "text-text-muted")}>
									{labels[index]}
								</span>
								<span className="text-text">
									{formatSetMain(
										t,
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
									{secondary === "" ? null : (
										<span className="ml-2 text-label text-text-muted">{secondary}</span>
									)}
								</span>
								{set.note ? (
									<p className="col-start-2 text-label text-text-muted italic">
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
					{text("common.action.try-again")}
				</Button>
			</PluginScreenFrame>
		);
	}
	if (source.data?.kind === "blocked") {
		return (
			<PluginScreenFrame title={message("client.template.title")}>
				<StatusMessage tone="error">{text("client.template.blocked")}</StatusMessage>
				<Button onClick={source.refetch}>{text("common.action.try-again")}</Button>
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
	const segments: { group: number | undefined; occurrences: TemplateOccurrenceProperties[] }[] = [];
	for (const occurrence of plan.exercises) {
		const index = plan.supersets?.findIndex(({ exercises: orders }) =>
			orders.includes(occurrence.exerciseOrder),
		);
		const group = index === undefined || index === -1 ? undefined : index;
		const last = segments.at(-1);
		if (group !== undefined && last?.group === group) {
			last.occurrences.push(occurrence);
		} else {
			segments.push({ group, occurrences: [occurrence] });
		}
	}
	const plannedSets = plan.exercises.reduce((total, { sets }) => total + sets.length, 0);
	return (
		<PluginScreenFrame hideTitle title={entity.name}>
			<ManagedAssetProvider
				assets={collectManagedAssetLocators(exercises.map((exercise) => exercise.images?.[0]))}
			>
				<div className="mx-auto flex w-full max-w-5xl flex-col gap-6 font-ui">
					<DetailHeader
						compact={compact}
						title={entity.name}
						actions={
							<>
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
							</>
						}
					/>
					<section
						aria-label={text("client.workouts.summary.label")}
						className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border-card bg-border"
					>
						{[
							{ value: plan.exercises.length, label: text("property.exercises") },
							{ value: plannedSets, label: text("client.editor.stat.planned-sets") },
						].map((stat) => (
							<div key={stat.label} className="flex flex-col gap-1 bg-surface p-4">
								<span className="text-label text-text-muted">{stat.label}</span>
								<span
									className={clsx(
										"font-semibold text-text tabular-nums",
										compact ? "text-heading" : "text-metric",
									)}
								>
									{stat.value}
								</span>
							</div>
						))}
					</section>
					{plan.comment ? (
						<Card className="text-body whitespace-pre-wrap text-text">{plan.comment}</Card>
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
							<h2 className="font-display text-heading text-text">{text("property.exercises")}</h2>
							<span className="text-body text-text-muted">
								{text("client.template.totals", {
									sets: plannedSets,
									exercises: plan.exercises.length,
								})}
							</span>
						</div>
						<div className={clsx("grid items-start gap-4", !compact && "grid-cols-2")}>
							{segments.map((segment) => {
								const cards = segment.occurrences.map((occurrence) => (
									<PlannedExercise
										compact={compact}
										imperial={imperial}
										occurrence={occurrence}
										key={occurrence.exerciseOrder}
										exercise={exercises.find(({ id }) => id === occurrence.exerciseId)}
									/>
								));
								const key = segment.occurrences.map(({ exerciseOrder }) => exerciseOrder).join("+");
								const group =
									segment.group === undefined ? undefined : plan.supersets?.[segment.group];
								return group === undefined ? (
									<Fragment key={key}>{cards}</Fragment>
								) : (
									<SupersetRail
										key={key}
										color={group.color}
										className="col-span-full"
										note={text("client.superset.group-note", { count: cards.length })}
										name={names.get(segment.group ?? -1) ?? text("client.superset.fallback")}
									>
										<div className={clsx("grid items-start gap-4", !compact && "grid-cols-2")}>
											{cards}
										</div>
									</SupersetRail>
								);
							})}
						</div>
					</section>
				</div>
			</ManagedAssetProvider>
		</PluginScreenFrame>
	);
}
