import { useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";
import { useFormatters, useT } from "@ryot-io/plugin-client-sdk/react";
import type { ReportingCalendar, TimeZone } from "@ryot-io/plugin-kit/schema";
import {
	Button,
	Card,
	metricDeltaDisplay,
	MetricGrid,
	SegmentedControl,
	StatusMessage,
	useMetricFormat,
} from "@ryot-io/plugin-ui-sdk";
import clsx from "clsx";
import type { ComponentProps } from "react";

import type { WorkoutSummary } from "../../shared/workout-list-recipes";
import { useFitnessMessages } from "../messages";
import { ProcessingNote } from "../workout-processing";
import { buildHeatmap, buildSummaryTiles, type PeriodKey } from "./model";

const levelClasses = [
	"bg-chart-seq-0",
	"bg-chart-seq-2",
	"bg-chart-seq-3",
	"bg-chart-seq-4",
	"bg-chart-seq-5",
] as const;

const headingClass = "text-label font-semibold text-text-muted";

export function WorkoutSummarySection(props: {
	readonly now: number;
	readonly isError: boolean;
	readonly imperial: boolean;
	readonly period: PeriodKey;
	readonly timeZone: TimeZone;
	readonly onRetry: () => void;
	readonly summary: undefined | WorkoutSummary;
	readonly weekStart: ReportingCalendar["weekStart"];
	readonly onPeriodChange: (period: PeriodKey) => void;
	readonly periods: ComponentProps<typeof SegmentedControl<PeriodKey>>["options"];
}) {
	const text = useFitnessMessages();
	const t = useT();
	const formatters = useFormatters();
	const format = useMetricFormat();
	const { compact } = useRyotViewport();
	const { period, summary } = props;
	let content = (
		<StatusMessage tone="pending">{text("client.workouts.summary.loading")}</StatusMessage>
	);
	if (summary === undefined && props.isError) {
		content = (
			<div className="flex flex-col items-start gap-3">
				<StatusMessage tone="error">{text("client.workouts.summary.failed")}</StatusMessage>
				<Button variant="secondary" onClick={props.onRetry}>
					{text("common.action.try-again")}
				</Button>
			</div>
		);
	}
	if (summary !== undefined) {
		content = (
			<div className="flex flex-wrap gap-4">
				<div className="min-w-0 flex-[999_1_560px]">
					<MetricGrid
						variant="tiles"
						compact={compact}
						metrics={buildSummaryTiles(
							t,
							formatters,
							text,
							summary,
							period,
							props.imperial,
							(delta) => metricDeltaDisplay(t, format, delta).text,
						)}
					/>
				</div>
				<Heatmap
					now={props.now}
					summary={summary}
					calendar={{ timeZone: props.timeZone, weekStart: props.weekStart }}
				/>
			</div>
		);
	}
	return (
		<section
			className="flex min-w-0 flex-col gap-3"
			aria-label={text("client.workouts.summary.label")}
		>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<h2 className={headingClass}>{text("client.workouts.period", { period })}</h2>
				<SegmentedControl
					value={period}
					options={props.periods}
					onChange={props.onPeriodChange}
					label={text("client.workouts.summary.period-label")}
				/>
			</div>
			<ProcessingNote />
			{content}
		</section>
	);
}

function Heatmap(props: {
	readonly now: number;
	readonly summary: WorkoutSummary;
	readonly calendar: ReportingCalendar;
}) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const { weeks, streak } = buildHeatmap(formatters, props.summary, props.now, props.calendar);
	const columns = {
		gridTemplateColumns: `repeat(${weeks.length}, minmax(0, calc(var(--spacing) * 2.75)))`,
	};
	return (
		<Card className="flex min-w-0 flex-[1_1_400px] flex-col gap-3">
			<div className="flex items-baseline justify-between gap-2 text-label">
				<span className="text-text-muted">
					{text("client.workouts.summary.consistency", { weeks: weeks.length })}
				</span>
				{streak > 1 ? (
					<span className="text-success">
						{text("client.workouts.summary.streak", { weeks: streak })}
					</span>
				) : null}
			</div>
			<div
				role="img"
				className="flex flex-col gap-1"
				aria-label={text("client.workouts.summary.heatmap-label", { weeks: weeks.length })}
			>
				<div style={columns} className="grid gap-0.75">
					{weeks.map((week) => (
						<div key={week.key} className="flex flex-col gap-0.75">
							{week.cells.map((cell) => (
								<span
									key={cell.key}
									className={clsx(
										"aspect-square rounded-sm",
										cell.level === null ? "bg-transparent" : levelClasses[cell.level],
									)}
								/>
							))}
						</div>
					))}
				</div>
				<div
					style={columns}
					aria-hidden="true"
					className="grid gap-0.75 text-micro text-text-muted"
				>
					{weeks.map(({ key, month }) => (
						<span key={key} className="whitespace-nowrap">
							{month}
						</span>
					))}
				</div>
			</div>
			<div className="flex items-center justify-end gap-2 text-micro text-text-muted">
				<span className="flex items-center gap-0.75">
					{text("client.workouts.summary.less")}
					{levelClasses.map((level) => (
						<span key={level} className={clsx("size-2.25 rounded-sm", level)} />
					))}
					{text("client.workouts.summary.more")}
				</span>
			</div>
		</Card>
	);
}
