import { useDisplayText, useFormatters } from "@ryot-io/plugin-client-sdk/react";
import type { TimeZone } from "@ryot-io/plugin-kit/schema";
import { ChartCard, Select } from "@ryot-io/plugin-ui-sdk";
import { Sparkline, TimeSeriesChart } from "@ryot-io/plugin-ui-sdk/charts";
import { formatDate } from "@ryot-io/plugin-ui-sdk/datetime";
import clsx from "clsx";
import { useMemo } from "react";

import { MEASUREMENT_PIN_LIMIT } from "../../shared/measurement-metric-operations";
import type { MetricRow } from "../../shared/measurement-metrics";
import { type FitnessText, useFitnessMessages } from "../messages";
import { formatChange, formatValue, isStale, nameWithUnit, type RangeKey } from "./model";

function LastLogged(props: {
	readonly now: number;
	readonly timeZone: TimeZone;
	readonly latestAt: null | string;
}) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const { now, latestAt, timeZone } = props;
	if (latestAt === null) {
		return null;
	}
	return (
		<span className="whitespace-nowrap">
			{isStale(latestAt, now)
				? text("client.measurements.last-date", {
						date: formatDate(formatters, "date", latestAt, timeZone),
					})
				: formatDate(formatters, "dayMonth", latestAt, timeZone)}
		</span>
	);
}

const pinHint = (text: FitnessText, pinnedCount: number) => {
	if (pinnedCount === 0) {
		return text("client.measurements.pin-hint-none", { limit: MEASUREMENT_PIN_LIMIT });
	}
	const remaining = MEASUREMENT_PIN_LIMIT - pinnedCount;
	return remaining === 1
		? text("client.measurements.pin-hint-one")
		: text("client.measurements.pin-hint-more", { remaining });
};

export function MetricTiles(props: {
	readonly now: number;
	readonly range: RangeKey;
	readonly timeZone: TimeZone;
	readonly selectedId: null | string;
	readonly rows: readonly MetricRow[];
	readonly onSelect: (metricId: string) => void;
}) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const { now, rows, range, timeZone, onSelect, selectedId } = props;
	return (
		<div
			role="group"
			aria-label={text("client.measurements.pinned-metrics")}
			className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3"
		>
			{rows.map(({ trend, change, summary, readingCount }) => {
				const { id, name, unit, latestAt, latestValue } = summary;
				const delta =
					change === null
						? text("client.measurements.range-readings", { range, count: readingCount })
						: text("client.measurements.range-change", {
								range,
								change: formatChange(formatters, text, change, unit),
							});
				return (
					<button
						key={id}
						type="button"
						onClick={() => onSelect(id)}
						aria-pressed={id === selectedId}
						className={clsx(
							"grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-end gap-x-3 gap-y-0.5 rounded-lg border px-4 py-3.5 text-left",
							id === selectedId ? "border-brand bg-brand-soft" : "border-border-card bg-surface",
						)}
					>
						<span className="col-span-2 flex justify-between gap-2 text-label text-text-muted">
							<span className="truncate">{name}</span>
							<LastLogged now={now} latestAt={latestAt} timeZone={timeZone} />
						</span>
						<span className="font-display text-metric text-text tabular-nums">
							{latestValue === null ? "—" : formatValue(formatters, text, latestValue, unit)}
						</span>
						<span className="row-span-2 col-start-2 row-start-2">
							<Sparkline
								tone="accent"
								points={trend}
								ariaLabel={text("client.measurements.trend-label", { name })}
							/>
						</span>
						<span className="text-label text-text-muted tabular-nums">{delta}</span>
					</button>
				);
			})}
			{rows.length >= MEASUREMENT_PIN_LIMIT ? null : (
				<p className="flex min-h-27 items-center justify-center rounded-lg border border-dashed border-border px-4 py-3.5 text-center text-label text-text-muted">
					{pinHint(text, rows.length)}
				</p>
			)}
		</div>
	);
}

export function MeasurementChart(props: {
	readonly now: number;
	readonly range: RangeKey;
	readonly compact: boolean;
	readonly timeZone: TimeZone;
	readonly selected: MetricRow;
	readonly compare: null | MetricRow;
	readonly others: readonly MetricRow[];
	readonly onCompareChange: (metricId: string) => void;
	readonly window: { readonly endAt: string; readonly startAt: string };
}) {
	const displayText = useDisplayText();
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const { range, others, window, compare, compact, selected, timeZone, onCompareChange } = props;
	const { name, unit, latestAt } = selected.summary;
	const primary = useMemo(
		() => ({
			trend: selected.trend,
			readings: selected.averages,
			label: text("client.measurements.grouped-average", { name }),
			formatValue: (value: number) => formatValue(formatters, text, value, unit),
		}),
		[formatters, text, name, unit, selected.trend, selected.averages],
	);
	const compareSeries = useMemo(
		() =>
			compare === null
				? undefined
				: {
						trend: compare.trend,
						readings: compare.averages,
						label: text("client.measurements.grouped-average", { name: compare.summary.name }),
						formatValue: (value: number) =>
							formatValue(formatters, text, value, compare.summary.unit),
					},
		[compare, formatters, text],
	);
	return (
		<section aria-label={text("client.measurements.chart-label")}>
			<ChartCard
				headingLevel={2}
				title={displayText(nameWithUnit(text, name, unit))}
				description={
					compare === null
						? undefined
						: text("client.measurements.versus", {
								name: nameWithUnit(text, compare.summary.name, compare.summary.unit),
							})
				}
				controls={
					<div className="flex items-center gap-2 text-label text-text-muted">
						<span>{text("client.measurements.compare-with")}</span>
						<Select
							onChange={onCompareChange}
							value={compare?.summary.id ?? ""}
							label={text("client.measurements.compare-with")}
							choices={[
								{ value: "", label: text("client.measurements.compare-nothing") },
								...others.map(({ summary }) => ({
									value: summary.id,
									label: displayText(summary.name),
								})),
							]}
						/>
					</div>
				}
			>
				{selected.averages.length === 0 ? (
					<div className="flex flex-col gap-1 py-16 text-center text-body text-text-muted">
						<p>{text("client.measurements.chart-empty", { name, range })}</p>
						{latestAt === null ? null : (
							<p>
								{text("client.measurements.chart-empty-last", {
									date: formatDate(formatters, "date", latestAt, timeZone),
								})}
							</p>
						)}
					</div>
				) : (
					<>
						<div className="text-label text-text-muted">
							<p>{text("client.measurements.chart-note")}</p>
							{compare === null ? null : (
								<p>
									{text("client.measurements.chart-right-axis", { name: compare.summary.name })}
								</p>
							)}
						</div>
						<TimeSeriesChart
							range={window}
							compact={compact}
							primary={primary}
							{...(compareSeries === undefined ? {} : { compare: compareSeries })}
							gapMs={Number.POSITIVE_INFINITY}
							ariaLabel={text("client.measurements.chart-over", { name, range })}
						/>
					</>
				)}
			</ChartCard>
		</section>
	);
}
