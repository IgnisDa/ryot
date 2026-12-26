import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import {
	AssetArtWell,
	useDisplayText,
	useFormatters,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import { Badge, Card, formatClock } from "@ryot-io/plugin-ui-sdk";
import clsx from "clsx";

import { durationDisplayUnit } from "../../shared/workout-units";
import { useAccountTimeZone } from "../account-time-zone";
import { WorkoutMediaViewer } from "../media-viewer";
import { useFitnessMessages } from "../messages";
import { setLabels, setLotName, setLots } from "../set-lots";
import { SupersetRail } from "../superset-rail";
import {
	type CardGroup,
	type ExerciseCard,
	personalBestLabel,
	type WorkoutSet,
} from "./details-model";
import {
	formatExerciseMeta,
	formatMeasure,
	formatNumber,
	formatSetMain,
	formatShortDate,
	formatSignedMeasure,
	joinMeta,
} from "./format";

function ExerciseArtwork(props: { readonly compact: boolean; readonly card: ExerciseCard }) {
	return (
		<AssetArtWell
			monogram={props.card.exercise.name}
			asset={props.card.exercise.images?.[0]}
			className={clsx("shrink-0", props.compact ? "size-11" : "size-14")}
		/>
	);
}

function RecordBadges(props: { readonly set: WorkoutSet }) {
	const text = useFitnessMessages();
	if (props.set.recordStatus !== "ready") {
		return null;
	}
	return (
		<span className="flex flex-wrap gap-1">
			{(props.set.personalBests ?? []).map((record) => (
				<Badge size="sm" key={record} variant="success">
					{personalBestLabel(text, record)}
				</Badge>
			))}
		</span>
	);
}

const wideColumns = (showOneRm: boolean, showRpe: boolean) => {
	if (showOneRm && showRpe) {
		return "grid-cols-[2.5rem_minmax(0,1.3fr)_minmax(0,0.9fr)_3rem_3.5rem_minmax(0,1.3fr)]";
	}
	if (showOneRm) {
		return "grid-cols-[2.5rem_minmax(0,1.3fr)_minmax(0,0.9fr)_3.5rem_minmax(0,1.3fr)]";
	}
	return showRpe
		? "grid-cols-[2.5rem_minmax(0,1.3fr)_3rem_3.5rem_minmax(0,1.3fr)]"
		: "grid-cols-[2.5rem_minmax(0,1.3fr)_3.5rem_minmax(0,1.3fr)]";
};

export function ExerciseGroups(props: {
	readonly compact: boolean;
	readonly imperial: boolean;
	readonly groups: readonly CardGroup[];
	readonly workoutStartedAt: null | string;
}) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	return (
		<div className={clsx("grid items-start gap-4", !props.compact && "grid-cols-2")}>
			{props.groups.map((group) =>
				group.kind === "single" ? (
					<ExerciseCardView
						card={group.card}
						key={group.card.key}
						compact={props.compact}
						imperial={props.imperial}
						workoutStartedAt={props.workoutStartedAt}
					/>
				) : (
					<SupersetRail
						color={group.color}
						className="col-span-full"
						key={group.cards.map((card) => card.key).join("+")}
						name={text("client.superset.name", { letter: group.label })}
						note={text("client.superset.alternate", {
							tags: formatters
								.list({ style: "long", type: "conjunction" })
								.format(group.cards.map((card) => card.supersetTag ?? "")),
						})}
					>
						<div className={clsx("grid items-start gap-4", !props.compact && "grid-cols-2")}>
							{group.cards.map((card) => (
								<ExerciseCardView
									card={card}
									key={card.key}
									compact={props.compact}
									imperial={props.imperial}
									workoutStartedAt={props.workoutStartedAt}
								/>
							))}
						</div>
					</SupersetRail>
				),
			)}
		</div>
	);
}

function RecordStatusNote(props: { readonly card: ExerciseCard }) {
	const text = useFitnessMessages();
	if (props.card.recordStatus === "ready") {
		return null;
	}
	return (
		<p role="status" className="px-4 pb-2 text-label text-text-muted">
			{props.card.recordStatus === "failed"
				? text("client.workout.records-failed")
				: text("client.workout.records-updating")}
		</p>
	);
}

function ExerciseCardView(props: {
	readonly compact: boolean;
	readonly imperial: boolean;
	readonly card: ExerciseCard;
	readonly workoutStartedAt: null | string;
}) {
	const displayText = useDisplayText();
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const timeZone = useAccountTimeZone();
	const t = useT();
	const { card, compact } = props;
	const meta = formatExerciseMeta(t, {
		targets: card.exercise.targets.items,
		equipment: card.exercise.equipment.items,
	});
	const totals =
		card.total === null && card.comparison === null && card.kind !== "reps_and_weight" ? null : (
			<div
				className={clsx(
					"flex",
					compact
						? "flex-wrap items-baseline gap-x-2"
						: "shrink-0 flex-col items-end gap-0.5 text-right",
				)}
			>
				{card.kind === "reps_and_weight" && card.total === null ? (
					<span className="text-body text-text-muted">{text("client.editor.stat.unknown")}</span>
				) : null}
				{card.total === null ? null : (
					<span className="text-body font-semibold text-text">
						{formatMeasure(formatters, text, card.total.value, card.total.measure, props.imperial)}
					</span>
				)}
				{card.comparison === null ? null : (
					<span
						className={clsx(
							"text-label",
							card.comparison.delta > 0 ? "text-success" : "text-text-muted",
						)}
					>
						{card.comparison.delta === 0
							? formatSignedMeasure(
									formatters,
									text,
									card.comparison.delta,
									card.comparison.measure,
									props.imperial,
								)
							: text("client.workout.vs-date", {
									date: formatShortDate(
										formatters,
										card.comparison.previousStartedAt,
										props.workoutStartedAt,
										timeZone,
									),
									change: formatSignedMeasure(
										formatters,
										text,
										card.comparison.delta,
										card.comparison.measure,
										props.imperial,
									),
								})}
					</span>
				)}
			</div>
		);
	return (
		<Card padding="none" data-exercise-id={card.exercise.id} className="min-w-0 overflow-hidden">
			<div className="flex items-start gap-3 px-4 pt-4 pb-3">
				<PluginLink
					to={{ kind: "entity", entityId: card.exercise.id }}
					aria-label={text("client.presentation.open", { name: card.exercise.name })}
				>
					<ExerciseArtwork card={card} compact={compact} />
				</PluginLink>
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<div className="flex min-w-0 items-center gap-2">
						{card.supersetTag === null ? null : (
							<span className="shrink-0 text-label font-semibold text-text-muted">
								{card.supersetTag}
							</span>
						)}
						<PluginLink className="min-w-0" to={{ kind: "entity", entityId: card.exercise.id }}>
							<h3 className="text-body font-semibold text-text">{card.exercise.name}</h3>
						</PluginLink>
					</div>
					{meta === "" || card.recordStatus !== "ready" ? null : (
						<p className="text-label text-text-muted">{meta}</p>
					)}
					{compact ? totals : null}
				</div>
				{compact ? null : totals}
			</div>
			{card.notes.map((note) => (
				<p
					key={note}
					className="mx-4 mb-3 rounded-md bg-surface-2 px-3 py-2 text-body text-text-muted"
				>
					{note}
				</p>
			))}
			<RecordStatusNote card={card} />
			<SetTable card={card} compact={compact} imperial={props.imperial} />
			{card.media ? (
				<WorkoutMediaViewer
					images={card.media.images}
					videos={card.media.videos}
					label={displayText(card.exercise.name)}
				/>
			) : null}
		</Card>
	);
}

function SetTable(props: {
	readonly compact: boolean;
	readonly imperial: boolean;
	readonly card: ExerciseCard;
}) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const t = useT();
	const { card, compact } = props;
	const labels = setLabels(card.sets.map((set) => set.setLot));
	const showRpe = card.sets.some((set) => set.rpe !== null);
	const showOneRm =
		card.kind === "reps_and_weight" && card.sets.some((set) => set.recordStatus === "ready");
	const columns = compact ? "grid-cols-[2rem_minmax(0,1fr)]" : wideColumns(showOneRm, showRpe);
	return (
		<div role="table" aria-label={text("client.workout.sets-for", { name: card.exercise.name })}>
			{compact ? null : (
				<div
					role="row"
					className={clsx(
						"grid gap-2 border-t border-border px-4 py-2 text-label font-semibold text-text-muted",
						columns,
					)}
				>
					<span role="columnheader">{text("client.workout.column-set")}</span>
					<span role="columnheader">{text("client.workout.column-performed")}</span>
					{showOneRm ? (
						<span role="columnheader">{text("client.workout.column-one-rm")}</span>
					) : null}
					{showRpe ? <span role="columnheader">{text("client.template.rpe-label")}</span> : null}
					<span role="columnheader">{text("property.planned-rest")}</span>
					<span role="columnheader">{text("client.workout.column-records")}</span>
				</div>
			)}
			{card.sets.map((set, index) => {
				const hasRecords = set.recordStatus === "ready" && (set.personalBests?.length ?? 0) > 0;
				const lot = setLots[set.setLot ?? "normal"];
				const secondary = joinMeta(t, [
					showOneRm && set.recordStatus === "ready" && set.oneRm !== null
						? text("client.workout.one-rm-value", {
								value: formatMeasure(formatters, text, set.oneRm, "weight", props.imperial),
							})
						: null,
					set.rpe === null ? null : text("client.template.rpe", { rpe: set.rpe }),
				]);
				return (
					<div
						role="row"
						key={set.id}
						data-record={hasRecords}
						className={clsx(
							"grid items-center gap-x-2 gap-y-0.5 border-t border-border px-4 py-2.5 text-body",
							columns,
						)}
					>
						<span
							role="cell"
							title={setLotName(text, set.setLot ?? "normal")}
							aria-label={text("client.workout.set-label", {
								label: labels[index] ?? "",
								name: setLotName(text, set.setLot ?? "normal"),
							})}
							className={clsx(
								"flex size-6.5 items-center justify-center rounded-pill bg-surface-2 text-label font-semibold",
								lot.tone ?? "text-text-muted",
							)}
						>
							{labels[index]}
						</span>
						<span role="cell" className="font-medium text-text">
							{formatSetMain(
								t,
								formatters,
								text,
								card.kind,
								set,
								props.imperial,
								durationDisplayUnit(card.exercise.defaultDurationUnit),
							)}
							{compact && secondary !== "" ? (
								<span className="ml-2 text-label font-normal text-text-muted">{secondary}</span>
							) : null}
						</span>
						{compact ? null : (
							<>
								{showOneRm ? (
									<span role="cell" className="text-text-muted">
										{set.recordStatus !== "ready" || set.oneRm === null
											? "—"
											: formatMeasure(formatters, text, set.oneRm, "weight", props.imperial)}
									</span>
								) : null}
								{showRpe ? (
									<span role="cell" className="font-medium text-text">
										{set.rpe === null ? "—" : formatNumber(formatters, set.rpe)}
									</span>
								) : null}
								<span role="cell" className="text-body text-text-muted">
									{set.restTime === null ? "—" : formatClock(set.restTime)}
								</span>
							</>
						)}
						{compact && !hasRecords ? null : (
							<span role="cell" className={clsx(compact && "col-start-2")}>
								<RecordBadges set={set} />
							</span>
						)}
						{set.note === null ? null : (
							<span className="col-start-2 col-end-[-1] text-label text-text-muted italic">
								{text("client.exercise.notes.quote", { note: set.note })}
							</span>
						)}
					</div>
				);
			})}
		</div>
	);
}
