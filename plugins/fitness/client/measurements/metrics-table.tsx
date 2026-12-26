import type { Text } from "@ryot-io/plugin-client-sdk/react";
import {
	formatError,
	useFormatters,
	useRyotMutation,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import type { TimeZone } from "@ryot-io/plugin-kit/schema";
import {
	DestructiveConfirmation,
	MenuButton,
	SegmentedControl,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { Sparkline } from "@ryot-io/plugin-ui-sdk/charts";
import { formatDate } from "@ryot-io/plugin-ui-sdk/datetime";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { DataTable } from "@ryot-io/plugin-ui-sdk/table";
import clsx from "clsx";
import { useRef, useState } from "react";

import { MEASUREMENT_PIN_LIMIT } from "../../shared/measurement-metric-operations";
import type { MetricRow, MetricSort } from "../../shared/measurement-metrics";
import type { MeasurementSummary } from "../../shared/measurement-recipes";
import { sectionHeadingClass } from "../exercise/styles";
import { type FitnessText, useFitnessMessages } from "../messages";
import { MetricDialog } from "./metric-dialog";
import { formatChange, formatValue, type RangeKey } from "./model";
import { deleteMetricMutation } from "./mutations";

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

export function MetricMenu(props: {
	readonly metric: MeasurementSummary;
	readonly metrics: readonly MeasurementSummary[];
}) {
	const t = useT();
	const text = useFitnessMessages();
	const { metric, metrics } = props;
	const { id, name, readingCount } = metric;
	const trigger = useRef<HTMLButtonElement>(null);
	const [dialog, setDialog] = useState<"edit" | "delete">();
	const remove = useRyotMutation(deleteMetricMutation);
	const close = () => setDialog(undefined);
	return (
		<>
			<MenuButton
				triggerRef={trigger}
				label={text("client.measurements.metric-options", { name })}
				items={[
					{
						key: "edit",
						icon: "pencil",
						onSelect: () => setDialog("edit"),
						label: text("common.action.edit"),
					},
					{
						key: "delete",
						icon: "trash-2",
						destructive: true,
						onSelect: () => setDialog("delete"),
						label: text("common.action.delete"),
					},
				]}
			/>
			{dialog === "edit" ? (
				<MetricDialog metric={metric} onClose={close} metrics={metrics} triggerRef={trigger} />
			) : null}
			{dialog === "delete" ? (
				<DestructiveConfirmation
					onClose={close}
					triggerRef={trigger}
					pending={remove.isPending}
					actionLabel={text("common.action.delete")}
					pendingLabel={text("common.status.deleting")}
					onConfirm={() => remove.mutate({ metricId: id })}
					title={text("client.measurements.delete-metric-title", { name })}
					detail={text("client.measurements.delete-metric-detail", { count: readingCount })}
					errorMessage={
						remove.error === null
							? undefined
							: formatError(t, remove.error, text("client.measurements.delete-metric-failed"))
					}
				/>
			) : null}
		</>
	);
}

export function MetricsTable(props: {
	readonly range: RangeKey;
	readonly compact: boolean;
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
	const { rows, sort, range, compact, timeZone, onSelect, selectedId, onSortChange } = props;
	const metrics = rows.map(({ summary }) => summary);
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
				{...(compact ? {} : { minWidth: "lg" })}
				getRowId={({ summary }) => summary.id}
				columns={[
					{
						id: "pin",
						headerClassName: "w-9",
						header: <span className="sr-only">{text("client.measurements.column-pin")}</span>,
					},
					{ id: "metric", header: text("client.measurements.column-metric") },
					{ id: "latest", align: "end", header: text("client.measurements.column-latest") },
					...(compact
						? []
						: ([
								{
									id: "change",
									align: "end",
									header: text("client.measurements.column-change", { range }),
								},
								{ id: "trend", header: text("client.measurements.column-trend") },
								{
									id: "last",
									align: "end",
									header: text("client.measurements.column-last-logged"),
								},
							] as const)),
					{
						id: "actions",
						headerClassName: "w-9",
						header: <span className="sr-only">{text("client.measurements.column-actions")}</span>,
					},
				]}
				renderRow={({ trend, change, summary, readingCount }) => {
					const { id, name, unit, latestAt, latestValue } = summary;
					const pinned = props.pinnedIds.has(id);
					const pinBlocked = !pinned && pinLimitReached;
					const changeText = change === null ? "—" : formatChange(formatters, text, change, unit);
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
										"touch-target relative block text-left text-body font-medium",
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
								{compact && change !== null ? (
									<span className="block text-text-muted">{changeText}</span>
								) : null}
							</td>
							{compact ? null : (
								<>
									<td className="px-3 py-2.5 text-right whitespace-nowrap text-text-muted">
										{changeText}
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
								</>
							)}
							<td className="px-1.5 py-2.5 text-right">
								<MetricMenu metric={summary} metrics={metrics} />
							</td>
						</tr>
					);
				}}
			/>
		</section>
	);
}
