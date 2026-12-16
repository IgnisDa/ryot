import type { Text } from "@ryot-io/plugin-client-sdk/react";
import { useFormatters } from "@ryot-io/plugin-client-sdk/react";
import type { TimeZone } from "@ryot-io/plugin-kit/schema";
import { SegmentedControl, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { Sparkline } from "@ryot-io/plugin-ui-sdk/charts";
import { formatDate } from "@ryot-io/plugin-ui-sdk/datetime";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { DataTable } from "@ryot-io/plugin-ui-sdk/table";
import clsx from "clsx";

import { MEASUREMENT_PIN_LIMIT } from "../../shared/measurement-metric-operations";
import type { MetricRow, MetricSort } from "../../shared/measurement-metrics";
import { sectionHeadingClass } from "../exercise/styles";
import { type FitnessText, useFitnessMessages } from "../messages";
import { formatChange, formatValue, type RangeKey } from "./model";

const sortOptions = (text: FitnessText) =>
	[
		{
			value: "recent",
			label: text("client.measurements.sort-recent"),
			content: text("client.measurements.sort-recent"),
		},
		{
			value: "changed",
			label: text("client.measurements.sort-changed"),
			content: text("client.measurements.sort-changed"),
		},
		{
			value: "az",
			label: text("client.measurements.sort-az"),
			content: text("client.measurements.sort-az"),
		},
	] as const satisfies readonly {
		readonly label: Text;
		readonly content: string;
		readonly value: MetricSort;
	}[];

export function MetricsTable(props: {
	readonly range: RangeKey;
	readonly sort: MetricSort;
	readonly timeZone: TimeZone;
	readonly pinPending: boolean;
	readonly selectedId: null | string;
	readonly rows: readonly MetricRow[];
	readonly pinError: string | undefined;
	readonly pinnedIds: ReadonlySet<string>;
	readonly onSelect: (metricId: string) => void;
	readonly onSortChange: (sort: MetricSort) => void;
	readonly onPinChange: (metricId: string, pinned: boolean) => void;
}) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const { rows, sort, range, timeZone, onSelect, selectedId, onSortChange } = props;
	const pinLimitReached = props.pinnedIds.size >= MEASUREMENT_PIN_LIMIT;
	return (
		<section
			className="flex min-w-0 flex-col gap-2.5"
			aria-label={text("client.measurements.all-metrics")}
		>
			<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-2">
				<h2 className={sectionHeadingClass}>{text("client.measurements.all-metrics")}</h2>
				<SegmentedControl
					value={sort}
					onChange={onSortChange}
					options={sortOptions(text)}
					label={text("client.measurements.sort-label")}
				/>
			</div>
			{props.pinError === undefined ? null : (
				<StatusMessage tone="error">{props.pinError}</StatusMessage>
			)}
			<DataTable
				data={rows}
				minWidth="lg"
				getRowId={({ summary }) => summary.id}
				columns={[
					{
						id: "pin",
						headerClassName: "w-9",
						header: <span className="sr-only">{text("client.measurements.column-pin")}</span>,
					},
					{ id: "metric", header: text("client.measurements.column-metric") },
					{ id: "latest", align: "end", header: text("client.measurements.column-latest") },
					{
						id: "change",
						align: "end",
						header: text("client.measurements.column-change", { range }),
					},
					{ id: "trend", header: text("client.measurements.column-trend") },
					{ id: "last", align: "end", header: text("client.measurements.column-last-logged") },
				]}
				renderRow={({ trend, change, summary, readingCount }) => {
					const { id, name, unit, latestAt, latestValue } = summary;
					const pinned = props.pinnedIds.has(id);
					const pinBlocked = !pinned && pinLimitReached;
					return (
						<tr className={clsx("border-t border-border", id === selectedId && "bg-brand-soft")}>
							<td className="px-3 py-2.5">
								<button
									type="button"
									aria-pressed={pinned}
									disabled={props.pinPending || pinBlocked}
									onClick={() => props.onPinChange(id, !pinned)}
									aria-label={text("client.measurements.pin-label", { name })}
									className={clsx(
										"inline-flex rounded-md p-1 disabled:opacity-50",
										pinned ? "text-brand" : "text-border-strong",
									)}
									title={
										pinBlocked
											? text("client.measurements.pin-limit", { limit: MEASUREMENT_PIN_LIMIT })
											: undefined
									}
								>
									<AppIcon name="star" className={clsx(pinned && "fill-current")} />
								</button>
							</td>
							<td className="px-3 py-2.5">
								<button
									type="button"
									onClick={() => onSelect(id)}
									aria-pressed={id === selectedId}
									className={clsx(
										"block text-left text-body font-medium",
										id === selectedId ? "text-brand" : "text-text",
									)}
								>
									{name}
								</button>
								<span className="block text-text-muted">
									{text("client.measurements.range-readings", { range, count: readingCount })}
								</span>
							</td>
							<td className="px-3 py-2.5 text-right whitespace-nowrap">
								{latestValue === null ? "—" : formatValue(formatters, text, latestValue, unit)}
							</td>
							<td className="px-3 py-2.5 text-right whitespace-nowrap text-text-muted">
								{change === null ? "—" : formatChange(formatters, text, change, unit)}
							</td>
							<td className="px-3 py-2.5">
								<Sparkline
									points={trend}
									tone={id === selectedId ? "accent" : "muted"}
									ariaLabel={text("client.measurements.trend-label", { name })}
								/>
							</td>
							<td className="px-3 py-2.5 text-right whitespace-nowrap text-text-muted">
								{latestAt === null ? "—" : formatDate(formatters, "date", latestAt, timeZone)}
							</td>
						</tr>
					);
				}}
			/>
		</section>
	);
}
