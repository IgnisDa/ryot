import {
	reportingRangeOptions,
	usePageContext,
	useRyotViewport,
} from "@ryot-io/plugin-client-sdk/plugin";
import {
	PreferencesGate,
	type RyotQueryResult,
	useEntitlement,
	useFormatters,
	useRyotMutation,
	useRyotQuery,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import { reportingRangeValue, type TimeZone } from "@ryot-io/plugin-kit/schema";
import {
	Button,
	EmptyState,
	entitlementActionLabel,
	SegmentedControl,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import clsx from "clsx";
import { useMemo, useRef, useState } from "react";

import {
	buildMetricRows,
	type MetricSort,
	sortMetricRows,
} from "../../../shared/measurement-metrics";
import type { MeasurementSeries, MeasurementSummary } from "../../../shared/measurement-recipes";
import {
	MeasurementDialogs,
	type MeasurementDialogState,
} from "../../measurements/measurement-logger";
import { MetricsTable } from "../../measurements/metrics-table";
import {
	measurementSelection,
	type RangeKey,
	rangeOptions,
	selectPinnedMetrics,
	type seriesWindow,
} from "../../measurements/model";
import { pinMetricMutation } from "../../measurements/mutations";
import { ChartCard, MetricTiles } from "../../measurements/overview";
import { seriesQuery, summaryQuery } from "../../measurements/queries";
import { ReadingLog } from "../../measurements/reading-log";
import { useFitnessMessageBuilder, useFitnessMessages } from "../../messages";
import { usePageNow } from "../../use-page-now";

const FREE_RANGE: RangeKey = "1M";

const rangeEntitlement = (range: RangeKey) =>
	reportingRangeOptions.find(
		({ value }) => value === reportingRangeValue(measurementSelection(range).range),
	)?.entitlement;

export default function MeasurementsPage() {
	return (
		<PreferencesGate>
			{({ timeZone }) => <MeasurementsPageBody timeZone={timeZone} />}
		</PreferencesGate>
	);
}

function MeasurementsBody(props: {
	readonly now: Date;
	readonly range: RangeKey;
	readonly compact: boolean;
	readonly timeZone: TimeZone;
	readonly result: RyotQueryResult<readonly MeasurementSummary[]>;
}) {
	const text = useFitnessMessages();
	const { result } = props;
	if (result.data === undefined) {
		return result.isError ? (
			<div className="flex flex-col items-start gap-3 font-ui">
				<StatusMessage tone="error">{text("client.measurements.load-failed")}</StatusMessage>
				<Button variant="secondary" onClick={result.refetch}>
					{text("common.action.try-again")}
				</Button>
			</div>
		) : (
			<StatusMessage tone="pending" className="font-ui">
				{text("client.measurements.loading")}
			</StatusMessage>
		);
	}
	if (result.data.length === 0) {
		return (
			<EmptyState
				className="font-ui"
				title={text("client.measurements.empty-title")}
				description={text("client.measurements.empty-description")}
			/>
		);
	}
	return <MeasurementsContent {...props} summaries={result.data} />;
}

function MeasurementsContent(props: {
	readonly now: Date;
	readonly range: RangeKey;
	readonly compact: boolean;
	readonly timeZone: TimeZone;
	readonly summaries: readonly MeasurementSummary[];
}) {
	const text = useFitnessMessages();
	const { now, range, compact, timeZone, summaries } = props;
	const metricIds = useMemo(() => summaries.map(({ id }) => id), [summaries]);
	const result = useRyotQuery(seriesQuery, {
		range,
		timeZone,
		metricIds,
		firstReadings: summaries.map(({ firstAt }) => ({ firstAt })),
	});
	if (result.data !== undefined) {
		return (
			<MeasurementsView
				now={now}
				range={range}
				compact={compact}
				timeZone={timeZone}
				summaries={summaries}
				series={result.data.series}
				window={result.data.window}
			/>
		);
	}
	if (result.isError) {
		return (
			<div className="flex flex-col items-start gap-3 font-ui">
				<StatusMessage tone="error">{text("client.measurements.trends-failed")}</StatusMessage>
				<Button variant="secondary" onClick={result.refetch}>
					{text("common.action.try-again")}
				</Button>
			</div>
		);
	}
	return (
		<StatusMessage tone="pending" className="font-ui">
			{text("client.measurements.loading-trends")}
		</StatusMessage>
	);
}

function MeasurementsPageBody({ timeZone }: { readonly timeZone: TimeZone }) {
	const t = useT();
	const text = useFitnessMessages();
	const message = useFitnessMessageBuilder();
	const { view } = usePageContext();
	const { compact } = useRyotViewport();
	const now = usePageNow();
	const pro = useEntitlement("pro");
	const [selectedRange, setRange] = useState<RangeKey>(pro.granted ? "1Y" : FREE_RANGE);
	const range =
		pro.granted || rangeEntitlement(selectedRange) === undefined ? selectedRange : FREE_RANGE;
	const [dialog, setDialog] = useState<MeasurementDialogState>();
	const addMetricTrigger = useRef<HTMLButtonElement>(null);
	const logTrigger = useRef<HTMLButtonElement>(null);
	const result = useRyotQuery(summaryQuery);
	const openDialog = (kind: MeasurementDialogState["kind"]) => {
		if (result.data !== undefined && !result.isFetching) {
			setDialog({ kind, metrics: result.data });
		}
	};
	const controls = (
		<div className={clsx("flex flex-wrap items-center gap-2.5", compact && "pb-4")}>
			<SegmentedControl
				value={range}
				onChange={setRange}
				optionClassName="px-3"
				label={text("client.measurements.time-range")}
				options={rangeOptions.map(({ key }) => {
					const entitlement = rangeEntitlement(key);
					const granted = entitlement === undefined || pro.granted;
					const name = text("client.measurements.range", { range: key });
					const label =
						entitlement === undefined
							? name
							: entitlementActionLabel(t, name, entitlement, granted);
					return { label, value: key, content: label, disabled: !granted };
				})}
			/>
			<Button
				ref={logTrigger}
				className="min-h-9 px-3.5 py-1.5"
				onClick={() => openDialog("log")}
				disabled={result.data === undefined || result.data.length === 0}
			>
				{text("client.measurements.log")}
			</Button>
			<Button
				variant="secondary"
				ref={addMetricTrigger}
				className="min-h-9 px-3 py-1.5"
				aria-disabled={result.isFetching}
				onClick={() => openDialog("add-metric")}
				disabled={result.data === undefined || result.isError}
			>
				{text("client.measurements.add-metric")}
			</Button>
		</div>
	);
	return (
		<PluginScreenFrame
			titleIcon={view?.icon ?? "ruler"}
			actions={compact ? undefined : controls}
			title={view ? view.name : message("client.measurements.title")}
		>
			{compact ? controls : null}
			<MeasurementsBody
				now={now}
				range={range}
				result={result}
				compact={compact}
				timeZone={timeZone}
			/>
			<MeasurementDialogs
				dialog={dialog}
				onClose={() => setDialog(undefined)}
				trigger={dialog?.kind === "log" ? logTrigger : addMetricTrigger}
			/>
		</PluginScreenFrame>
	);
}

function MeasurementsView(props: {
	readonly now: Date;
	readonly range: RangeKey;
	readonly compact: boolean;
	readonly timeZone: TimeZone;
	readonly series: readonly MeasurementSeries[];
	readonly window: ReturnType<typeof seriesWindow>;
	readonly summaries: readonly MeasurementSummary[];
}) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const { now, range, series, window, compact, timeZone, summaries } = props;
	const [sort, setSort] = useState<MetricSort>("recent");
	const [selectedChoice, setSelectedChoice] = useState<null | string>(null);
	const [compareChoice, setCompareChoice] = useState("");
	const pin = useRyotMutation(pinMetricMutation);
	const rows = useMemo(
		() => buildMetricRows(summaries, series, { timeZone, bucket: window.bucket }),
		[summaries, series, window.bucket, timeZone],
	);
	const tiles = useMemo(
		() =>
			selectPinnedMetrics(summaries).flatMap(({ id }) =>
				rows.filter(({ summary }) => summary.id === id),
			),
		[summaries, rows],
	);
	const pinnedIds = useMemo(() => new Set(tiles.map(({ summary }) => summary.id)), [tiles]);
	const sortedRows = useMemo(
		() => sortMetricRows(rows, sort, formatters.compareText),
		[formatters, rows, sort],
	);
	const selected = rows.find(({ summary }) => summary.id === selectedChoice) ?? tiles[0] ?? rows[0];
	const compare =
		rows.find(
			({ summary }) => summary.id === compareChoice && summary.id !== selected?.summary.id,
		) ?? null;
	const select = (metricId: string) => {
		setSelectedChoice(metricId);
		if (metricId === compareChoice) {
			setCompareChoice("");
		}
	};
	return (
		<div className="flex min-w-0 flex-col gap-6">
			<MetricTiles
				now={now}
				rows={tiles}
				range={range}
				onSelect={select}
				timeZone={timeZone}
				selectedId={selected?.summary.id ?? null}
			/>
			{selected === undefined ? null : (
				<ChartCard
					now={now}
					range={range}
					window={window}
					compare={compare}
					compact={compact}
					selected={selected}
					timeZone={timeZone}
					onCompareChange={setCompareChoice}
					others={rows.filter(({ summary }) => summary.id !== selected.summary.id)}
				/>
			)}
			<MetricsTable
				sort={sort}
				range={range}
				rows={sortedRows}
				onSelect={select}
				timeZone={timeZone}
				pinnedIds={pinnedIds}
				onSortChange={setSort}
				pinPending={pin.isPending}
				selectedId={selected?.summary.id ?? null}
				onPinChange={(metricId, pinned) => pin.mutate({ pinned, metricId })}
				pinError={pin.error === null ? undefined : text("client.measurements.pin-failed")}
			/>
			<ReadingLog
				key={range}
				range={range}
				timeZone={timeZone}
				metrics={rows.map(({ summary }) => summary)}
				columns={tiles.map(({ summary }) => summary)}
			/>
		</div>
	);
}
