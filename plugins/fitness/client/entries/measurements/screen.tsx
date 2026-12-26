import {
	PluginLink,
	useEntitledRange,
	useEntitlementRecheck,
	usePageContext,
	usePluginLocation,
	useRyotViewport,
} from "@ryot-io/plugin-client-sdk/plugin";
import {
	PreferencesGate,
	type RyotQueryResult,
	useFormatters,
	useNow,
	useRyotMutation,
	useRyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import type { TimeZone } from "@ryot-io/plugin-kit/schema";
import {
	Button,
	buttonClassName,
	EmptyState,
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
import { importPage } from "../../home/first-run";
import { LogMeasurementButton } from "../../home/measurements-card";
import {
	MeasurementDialogs,
	type MeasurementDialogState,
	useMeasurementLogger,
} from "../../measurements/measurement-logger";
import { MetricMenu, MetricsTable } from "../../measurements/metrics-table";
import {
	measurementSelection,
	type RangeKey,
	rangeOptions,
	selectPinnedMetrics,
	type seriesWindow,
} from "../../measurements/model";
import { pinMetricMutation } from "../../measurements/mutations";
import { MeasurementChart, MetricTiles } from "../../measurements/overview";
import { seriesQuery, summaryQuery } from "../../measurements/queries";
import { ReadingLog } from "../../measurements/reading-log";
import { useFitnessMessageBuilder, useFitnessMessages } from "../../messages";

export default function MeasurementsPage() {
	const location = usePluginLocation();
	const metricId = location.kind === "entity" ? location.entityId : null;
	return (
		<PreferencesGate>
			{({ timeZone }) => (
				<MeasurementsPageBody timeZone={timeZone} metricId={metricId} key={metricId ?? ""} />
			)}
		</PreferencesGate>
	);
}

function MeasurementsBody(props: {
	readonly now: number;
	readonly range: RangeKey;
	readonly compact: boolean;
	readonly timeZone: TimeZone;
	readonly metricId: null | string;
	readonly result: RyotQueryResult<readonly MeasurementSummary[]>;
}) {
	const text = useFitnessMessages();
	const { result } = props;
	if (result.data === undefined) {
		return result.isError ? (
			<div className="flex flex-col items-start gap-3">
				<StatusMessage tone="error">{text("client.measurements.load-failed")}</StatusMessage>
				<Button variant="secondary" onClick={result.refetch}>
					{text("common.action.try-again")}
				</Button>
			</div>
		) : (
			<StatusMessage tone="pending">{text("client.measurements.loading")}</StatusMessage>
		);
	}
	if (result.data.every(({ readingCount }) => readingCount === 0)) {
		return <NothingLogged metrics={result.data} />;
	}
	return <MeasurementsContent {...props} summaries={result.data} />;
}

/** Until the first reading there is nothing to chart: only the metrics to log a value for. */
function NothingLogged(props: { readonly metrics: readonly MeasurementSummary[] }) {
	const text = useFitnessMessages();
	const logger = useMeasurementLogger();
	const { metrics } = props;
	return (
		<div className="grid justify-items-center">
			<EmptyState
				title={text("client.measurements.empty-title")}
				action={
					<>
						<LogMeasurementButton
							variant="primary"
							measurement={logger}
							label={text(
								metrics.length === 0 ? "client.measurements.add-metric" : "client.measurements.log",
							)}
						/>
						{metrics.length === 0 ? (
							<PluginLink to={importPage} className={buttonClassName("secondary")}>
								{text("client.home.import-history")}
							</PluginLink>
						) : null}
					</>
				}
			/>
			<ul className="flex flex-wrap justify-center gap-x-3 text-body text-text-muted">
				{metrics.map((metric) => (
					<li key={metric.id} className="flex items-center">
						{metric.name}
						<MetricMenu metric={metric} metrics={metrics} />
					</li>
				))}
			</ul>
		</div>
	);
}

function MeasurementsContent(props: {
	readonly now: number;
	readonly range: RangeKey;
	readonly compact: boolean;
	readonly timeZone: TimeZone;
	readonly metricId: null | string;
	readonly summaries: readonly MeasurementSummary[];
}) {
	const text = useFitnessMessages();
	const { now, range, compact, timeZone, metricId, summaries } = props;
	const metricIds = useMemo(() => summaries.map(({ id }) => id), [summaries]);
	const result = useRyotQuery(seriesQuery, {
		range,
		timeZone,
		metricIds,
		firstReadings: summaries.map(({ firstAt }) => ({ firstAt })),
	});
	useEntitlementRecheck(result.error);
	let trends = (
		<StatusMessage tone="pending">{text("client.measurements.loading-trends")}</StatusMessage>
	);
	if (result.data !== undefined) {
		trends = (
			<MeasurementsView
				now={now}
				range={range}
				compact={compact}
				timeZone={timeZone}
				metricId={metricId}
				summaries={summaries}
				series={result.data.series}
				window={result.data.window}
			/>
		);
	} else if (result.isError) {
		trends = (
			<div className="flex flex-col items-start gap-3">
				<StatusMessage tone="error">{text("client.measurements.trends-failed")}</StatusMessage>
				<Button variant="secondary" onClick={result.refetch}>
					{text("common.action.try-again")}
				</Button>
			</div>
		);
	}
	return (
		<div className="flex min-w-0 flex-col gap-6">
			{trends}
			<ReadingLog
				compact={compact}
				metrics={summaries}
				timeZone={timeZone}
				columns={selectPinnedMetrics(summaries)}
			/>
		</div>
	);
}

function MeasurementsPageBody(props: {
	readonly timeZone: TimeZone;
	/** The metric this page was opened for. */
	readonly metricId: null | string;
}) {
	const { metricId, timeZone } = props;
	const text = useFitnessMessages();
	const message = useFitnessMessageBuilder();
	const { view } = usePageContext();
	const { compact } = useRyotViewport();
	const now = useNow(60_000);
	const { range, select, options } = useEntitledRange({
		free: "1M",
		preferred: "1Y",
		keys: rangeOptions.map(({ key }) => key),
		rangeOf: (key) => measurementSelection(key).range,
		label: (key) => text("client.measurements.range", { range: key }),
	});
	const [dialog, setDialog] = useState<MeasurementDialogState>();
	const addMetricTrigger = useRef<HTMLButtonElement>(null);
	const logTrigger = useRef<HTMLButtonElement>(null);
	const result = useRyotQuery(summaryQuery);
	const openDialog = (kind: MeasurementDialogState["kind"]) => {
		if (result.data !== undefined && !result.isFetching) {
			setDialog({ kind, metrics: result.data });
		}
	};
	const unlogged = result.data?.every(({ readingCount }) => readingCount === 0) ?? false;
	const controls =
		result.data?.length === 0 ? null : (
			<div className={clsx("flex flex-wrap items-center gap-2.5", compact && "pb-4")}>
				{unlogged ? null : (
					<>
						<SegmentedControl
							value={range}
							onChange={select}
							options={options}
							label={text("client.measurements.time-range")}
						/>
						<Button
							ref={logTrigger}
							onClick={() => openDialog("log")}
							disabled={result.data === undefined}
						>
							{text("client.measurements.log")}
						</Button>
					</>
				)}
				<Button
					variant="secondary"
					ref={addMetricTrigger}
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
				metricId={metricId}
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
	readonly now: number;
	readonly range: RangeKey;
	readonly compact: boolean;
	readonly timeZone: TimeZone;
	readonly metricId: null | string;
	readonly series: readonly MeasurementSeries[];
	readonly window: ReturnType<typeof seriesWindow>;
	readonly summaries: readonly MeasurementSummary[];
}) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const { now, range, series, window, compact, timeZone, summaries } = props;
	const [sort, setSort] = useState<MetricSort>("recent");
	const [selectedChoice, setSelectedChoice] = useState(props.metricId);
	const [compareChoice, setCompareChoice] = useState("");
	const pin = useRyotMutation(pinMetricMutation);
	const rows = useMemo(() => buildMetricRows(summaries, series), [summaries, series]);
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
		<>
			<MetricTiles
				now={now}
				rows={tiles}
				range={range}
				onSelect={select}
				timeZone={timeZone}
				selectedId={selected?.summary.id ?? null}
			/>
			{selected === undefined ? null : (
				<MeasurementChart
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
				compact={compact}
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
		</>
	);
}
