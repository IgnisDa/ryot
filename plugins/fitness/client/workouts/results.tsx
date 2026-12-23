import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import {
	type Formatters,
	type Text,
	useDisplayText,
	useFormatters,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import {
	Badge,
	Card,
	Disclosure,
	DisclosurePanel,
	DisclosureTrigger,
	formatDuration,
	type ItemSelection,
	metricDeltaDisplay,
	MetricGrid,
	SelectableItem,
	useMetricFormat,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { DataTable, type DataTableColumn } from "@ryot-io/plugin-ui-sdk/table";
import clsx from "clsx";
import { useState } from "react";

import { type FitnessText, useFitnessMessages } from "../messages";
import { formatNumber, formatSetMain } from "../workout/format";
import {
	cardVolume,
	comparisonLabel,
	countLabel,
	describeDuration,
	type PreviousWorkoutComparison,
	type WeekSection,
	type WorkoutCard,
	workoutMetrics,
} from "./model";
import { toneClasses } from "./styles";

export function WorkoutWeeks(props: {
	readonly layout: "grid" | "list";
	readonly sections: readonly WeekSection[];
	readonly selection: undefined | ItemSelection;
}) {
	const displayText = useDisplayText();
	return (
		<div className="flex min-w-0 flex-col gap-7">
			{props.sections.map((section) => (
				<section key={section.key} aria-label={section.title} className="flex flex-col gap-3.5">
					<div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2 border-b border-border pb-2.5">
						<h2 className="text-heading font-semibold text-text">
							{section.title}
							{section.range === null ? null : (
								<span className="ml-2 text-body font-normal text-text-muted">{section.range}</span>
							)}
						</h2>
						{section.totals === null ? null : (
							<span className="text-label text-text-muted tabular-nums">{section.totals}</span>
						)}
					</div>
					{props.layout === "grid" ? (
						<div className="grid grid-cols-[repeat(auto-fill,minmax(320px,1fr))] gap-3.5">
							{section.cards.map((card) => (
								<SelectableItem
									id={card.id}
									key={card.id}
									selection={props.selection}
									label={displayText(card.name)}
								>
									<WorkoutGridCard card={card} />
								</SelectableItem>
							))}
						</div>
					) : (
						<div className="flex flex-col">
							{section.cards.map((card) => (
								<SelectableItem
									id={card.id}
									key={card.id}
									selection={props.selection}
									label={displayText(card.name)}
								>
									<WorkoutListRow card={card} />
								</SelectableItem>
							))}
						</div>
					)}
				</section>
			))}
		</div>
	);
}

const workoutTableColumns = (
	text: FitnessText,
	formatters: Formatters,
	displayText: (text: string) => Text,
	selection: undefined | ItemSelection,
): readonly DataTableColumn<WorkoutCard>[] => [
	{
		id: "date",
		cellClassName: "whitespace-nowrap",
		header: text("client.workouts.column-date"),
		cell: (card) => (
			<>
				<span className="block">{card.day ?? "—"}</span>
				<span className="text-text-muted">{card.time}</span>
			</>
		),
	},
	{
		id: "workout",
		header: text("client.workouts.column-workout"),
		cell: (card) => (
			<SelectableItem id={card.id} selection={selection} label={displayText(card.name)}>
				<WorkoutName card={card} />
			</SelectableItem>
		),
	},
	{
		id: "muscles",
		cellClassName: "text-text-muted",
		header: text("browse.field.muscles"),
		cell: (card) =>
			card.muscles.length === 0
				? "—"
				: formatters.list({ type: "conjunction" }).format(card.muscles),
	},
	{
		align: "end",
		id: "duration",
		header: text("property.duration"),
		cell: (card) => (
			<>
				{card.duration === null ? "—" : formatDuration(formatters, card.duration.seconds)}
				{card.duration?.kind === "elapsed" ? (
					<span className="block text-micro text-text-muted">
						{text("client.workouts.elapsed-caption")}
					</span>
				) : null}
			</>
		),
	},
	{
		align: "end",
		id: "exercises",
		cellClassName: "text-text-muted",
		header: text("property.exercises"),
		cell: (card) => formatNumber(formatters, card.exercises),
	},
	{
		id: "sets",
		align: "end",
		header: text("property.sets"),
		cellClassName: "text-text-muted",
		cell: (card) => formatNumber(formatters, card.sets),
	},
	{
		id: "volume",
		align: "end",
		header: text("property.volume"),
		cell: (card) => cardVolume(formatters, text, card) ?? "—",
	},
	{
		align: "end",
		id: "records",
		header: text("client.workouts.prs-caption"),
		cell: (card) => <RecordCount count={card.personalBests} />,
	},
];

export function WorkoutTable(props: {
	readonly cards: readonly WorkoutCard[];
	readonly selection: undefined | ItemSelection;
}) {
	const displayText = useDisplayText();
	const text = useFitnessMessages();
	const formatters = useFormatters();
	return (
		<DataTable
			minWidth="xl"
			data={props.cards}
			getRowId={(card) => card.id}
			columns={workoutTableColumns(text, formatters, displayText, props.selection)}
		/>
	);
}

export function WorkoutGridCard(props: { readonly card: WorkoutCard }) {
	const { card } = props;
	const { best, text, muscles, formatters } = useCardText(card);
	return (
		<Card padding="none" className="flex min-w-0 flex-col overflow-hidden">
			<article
				data-layout="grid"
				aria-label={card.name}
				data-entity-id={card.id}
				className="flex flex-1 flex-col"
			>
				<div className="flex items-start justify-between gap-3 px-4.5 pt-4">
					<div className="flex min-w-0 flex-col gap-0.5">
						<WorkoutName card={card} className="text-heading" />
						{card.day === null ? null : (
							<span className="flex flex-wrap gap-x-3 text-label text-text-muted tabular-nums">
								<span>{card.day}</span>
								<span>{card.time}</span>
							</span>
						)}
					</div>
					<RecordBadge count={card.personalBests} />
				</div>
				<div className="px-4.5 py-3.5">
					<MetricGrid
						compact={false}
						variant="plain"
						metrics={workoutMetrics(text, formatters, card)}
					/>
				</div>
				{card.muscles.length === 0 ? null : (
					<p className="px-4.5 pb-3.5 text-label text-text-muted">
						{formatters.list({ type: "conjunction" }).format(muscles)}
					</p>
				)}
				{card.top.length === 0 ? null : (
					<ul className="flex flex-col gap-2 border-t border-border px-4.5 py-3 text-label">
						{card.top.map((line) => (
							<li key={line.key} className="flex items-baseline gap-2.5">
								<span className="min-w-0 flex-1 truncate text-text">
									<span>{line.name}</span>
									{line.record ? (
										<span className="ml-1.5 inline-flex align-middle">
											<RecordStar />
										</span>
									) : null}
								</span>
								<span
									className={clsx(
										"whitespace-nowrap tabular-nums",
										line.record ? "text-brand-text" : "text-text-muted",
									)}
								>
									{best(line)}
								</span>
							</li>
						))}
						{card.moreExercises > 0 ? (
							<li className="text-label text-text-muted">
								{text("client.workouts.more-exercises", { count: card.moreExercises })}
							</li>
						) : null}
					</ul>
				)}
				{card.comparison.kind === "none" ? null : (
					<div className="mt-auto flex items-center justify-between gap-2 border-t border-border bg-bg/40 px-4.5 py-2.5 text-label">
						<Comparison comparison={card.comparison} />
					</div>
				)}
			</article>
		</Card>
	);
}

export function WorkoutListRow(props: { readonly card: WorkoutCard }) {
	const { card } = props;
	const { best, text, volume, muscles, duration, formatters } = useCardText(card);
	const t = useT();
	const format = useMetricFormat();
	const [open, setOpen] = useState(false);
	const change =
		card.comparison.kind === "none" ? null : metricDeltaDisplay(t, format, card.comparison.change);
	const changeTone = change === null ? null : change.tone;
	return (
		<article
			data-layout="list"
			aria-label={card.name}
			data-entity-id={card.id}
			className="border-b border-border"
		>
			<Disclosure open={open} onOpenChange={setOpen}>
				<div className="flex flex-wrap items-center gap-x-5 gap-y-3 px-1 py-3.5">
					<div className="flex w-13 flex-none flex-col items-center rounded-md border border-border bg-surface py-1.5 tabular-nums">
						<span className="text-micro text-text-muted">{card.weekday}</span>
						<span className="text-heading font-semibold text-text">{card.dayOfMonth}</span>
					</div>
					<div className="flex min-w-0 flex-[999_1_300px] flex-col gap-1">
						<div className="flex flex-wrap items-baseline gap-x-2.5">
							<WorkoutName card={card} className="text-body" />
							<span className="text-label text-text-muted tabular-nums">{card.time}</span>
							{muscles.length === 0 ? null : (
								<span className="text-label text-text-muted">
									{formatters.list({ type: "conjunction" }).format(muscles)}
								</span>
							)}
						</div>
						<span className="truncate text-label text-text-muted">
							{formatters.list({ type: "conjunction" }).format(card.lines.map(({ name }) => name))}
						</span>
					</div>
					<div className="grid flex-[1_1_420px] grid-cols-[repeat(4,minmax(0,1fr))_auto] items-center gap-3 text-right text-body tabular-nums">
						<span>
							<span className="block font-semibold text-text">{duration?.value ?? "—"}</span>
							<span className="text-micro text-text-muted">
								{text("client.workouts.duration-caption", {
									kind: card.duration?.kind ?? "active",
								})}
							</span>
						</span>
						<span>
							<span className="block font-semibold text-text">{volume ?? "—"}</span>
							<span
								className={clsx(
									"text-micro",
									changeTone === null ? "text-text-muted" : toneClasses[changeTone],
								)}
							>
								{change === null || changeTone === null
									? text("client.workouts.volume-caption")
									: change.text}
							</span>
						</span>
						<span>
							<span className="block font-semibold text-text">
								{formatNumber(formatters, card.sets)}
							</span>
							<span className="text-micro text-text-muted">
								{text("client.workouts.sets-caption")}
							</span>
						</span>
						<span>
							<RecordCount className="block" count={card.personalBests} />
							<span className="text-micro text-text-muted">
								{text("client.workouts.prs-caption")}
							</span>
						</span>
						<DisclosureTrigger
							variant="inline"
							className="size-7 justify-center rounded-md bg-surface-2 text-text-muted"
							label={text(open ? "client.workouts.collapse" : "client.workouts.expand", {
								name: card.name,
							})}
						/>
					</div>
				</div>
				<DisclosurePanel className="pb-4 @2xl:pl-18">
					<DataTable
						minWidth="md"
						data={card.lines}
						getRowId={(line) => line.key}
						columns={workoutLineColumns(text, best)}
						bodyEndRows={
							card.comparison.kind === "none"
								? []
								: [
										{
											id: "comparison",
											cellClassName: "px-3 py-2.5",
											content: (
												<div className="flex items-center justify-between gap-2">
													<Comparison comparison={card.comparison} />
												</div>
											),
										},
									]
						}
					/>
				</DisclosurePanel>
			</Disclosure>
		</article>
	);
}

const workoutLineColumns = (
	text: FitnessText,
	best: (line: WorkoutCard["lines"][number]) => string,
): readonly DataTableColumn<WorkoutCard["lines"][number]>[] => [
	{
		id: "exercise",
		header: text("client.editor.exercise"),
		cell: (line) => (
			<>
				<span>{line.name}</span>
				{line.record ? (
					<span className="ml-1.5 inline-flex items-center gap-1 align-middle text-micro text-brand-text">
						<RecordStar />
						{text("client.workouts.pr")}
					</span>
				) : null}
			</>
		),
	},
	{
		id: "sets",
		align: "end",
		cell: (line) => line.sets,
		header: text("property.sets"),
		cellClassName: "text-text-muted",
	},
	{ id: "best", cell: best, align: "end", header: text("client.workouts.column-best-set") },
];

function RecordStar() {
	return <AppIcon size="xs" name="star" className="text-brand-text" />;
}

function WorkoutName(props: { readonly card: WorkoutCard; readonly className?: string }) {
	return (
		<PluginLink to={{ kind: "entity", entityId: props.card.id }}>
			<span className={clsx("font-semibold text-text", props.className)}>{props.card.name}</span>
		</PluginLink>
	);
}

function RecordBadge(props: { readonly count: null | number }) {
	const text = useFitnessMessages();
	return props.count !== null && props.count > 0 ? (
		<Badge variant="success">
			<AppIcon size="xs" name="star" />
			{countLabel(text, "pr", props.count)}
		</Badge>
	) : null;
}

function RecordCount(props: { readonly className?: string; readonly count: null | number }) {
	const formatters = useFormatters();
	return (
		<span
			className={clsx(
				"font-semibold",
				props.count !== null && props.count > 0 ? "text-brand-text" : "text-text-muted",
				props.className,
			)}
		>
			{props.count !== null && props.count > 0 ? formatNumber(formatters, props.count) : "—"}
		</span>
	);
}

function useCardText(card: WorkoutCard) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const t = useT();
	return {
		text,
		formatters,
		volume: cardVolume(formatters, text, card),
		duration: card.duration === null ? null : describeDuration(formatters, text, card.duration),
		best: (line: WorkoutCard["lines"][number]) =>
			formatSetMain(t, formatters, text, line.best.exerciseKind, line.best, card.imperial),
		muscles:
			card.moreMuscles > 0
				? [...card.muscles, text("client.format.more-count", { count: card.moreMuscles })]
				: card.muscles,
	};
}

function Comparison(props: { readonly comparison: PreviousWorkoutComparison }) {
	const t = useT();
	const text = useFitnessMessages();
	const format = useMetricFormat();
	const { comparison } = props;
	const change = metricDeltaDisplay(t, format, comparison.change);
	return (
		<>
			<span className="truncate text-text-muted">{comparisonLabel(text, comparison)}</span>
			{change.tone === null ? null : (
				<span
					className={clsx("font-semibold whitespace-nowrap tabular-nums", toneClasses[change.tone])}
				>
					{change.tone === "neutral"
						? text("client.workouts.volume-unchanged")
						: text("client.workouts.volume-change", { change: change.text })}
				</span>
			)}
		</>
	);
}
