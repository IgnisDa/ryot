import { usePeriodCaption, useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";
import { useDisplayText, usePluginIdentity, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { calendarBuckets, type Reported, type ReportingPeriod } from "@ryot-io/plugin-kit/schema";
import { ChartCard, countUnit, QueryStatus, Select, useMetricFormat } from "@ryot-io/plugin-ui-sdk";
import { type ChartView, PeriodTrendChart } from "@ryot-io/plugin-ui-sdk/charts";
import { type ReactNode, useMemo, useState } from "react";

import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { useMediaMessages } from "../messages";
import { type ShortVideoPeriod, shortVideoTrendQuery } from "./queries";

type Counts = readonly { readonly at: string; readonly count: number }[];
type Trend = Reported<{ readonly current: Counts; readonly previous: Counts }>;

const ALL_APPS = "";

const total = (counts: Counts) => counts.reduce((sum, { count }) => sum + count, 0);

const buckets = ({ reporting }: Trend, counts: Counts, period: null | ReportingPeriod) =>
	calendarBuckets(counts, { ...reporting.resolved, period, at: ({ at }) => at }).map(
		({ date, points }) => ({ at: date, value: total(points) }),
	);

export const useShortVideoUnit = () => {
	const text = useMediaMessages();
	return useMemo(() => countUnit((count) => text("analytics.unit.short-video", { count })), [text]);
};

/** The short videos watched over a period, in one app or in all of them. */
export function ShortVideoTrend(props: {
	readonly apps: readonly string[];
	readonly rangeControl?: ReactNode;
	readonly period: ShortVideoPeriod;
}) {
	const text = useMediaMessages();
	const format = useMetricFormat();
	const unit = useShortVideoUnit();
	const displayText = useDisplayText();
	const reference = usePluginIdentity(PLUGIN_PACKAGE_ID);
	const periodCaption = usePeriodCaption();
	const { compact } = useRyotViewport();
	const [chosenApp, setChosenApp] = useState(ALL_APPS);
	const app = props.apps.includes(chosenApp) ? chosenApp : ALL_APPS;
	const [view, setView] = useState<ChartView>("chart");
	const trend = useRyotQuery(shortVideoTrendQuery, {
		...props.period,
		reference,
		app: app === ALL_APPS ? undefined : app,
	});
	return (
		<ChartCard
			title={
				trend.data === undefined
					? text("saved-view.short-videos.name")
					: format.formatMetric(total(trend.data.current), unit)
			}
			controls={
				<>
					{props.apps.length < 2 ? null : (
						<Select
							value={app}
							variant="compact"
							onChange={setChosenApp}
							label={text("property.app")}
							choices={[
								{ value: ALL_APPS, label: text("short-videos.all-apps") },
								...props.apps.map((value) => ({ value, label: displayText(value) })),
							]}
						/>
					)}
					{props.rangeControl}
				</>
			}
		>
			<QueryStatus query={trend} onRetry={trend.refetch}>
				{(loaded) => {
					const { current, previous, grouping, timeZone } = loaded.reporting.resolved;
					return (
						<PeriodTrendChart
							unit={unit}
							compact={compact}
							grouping={grouping}
							timeZone={timeZone}
							label={periodCaption(current)}
							view={{ value: view, onChange: setView }}
							current={buckets(loaded, loaded.current, current)}
							ariaLabel={text("short-videos.chart-label", { period: periodCaption(current) })}
							previous={
								previous === null
									? undefined
									: {
											label: periodCaption(previous),
											points: buckets(loaded, loaded.previous, previous),
										}
							}
						/>
					);
				}}
			</QueryStatus>
		</ChartCard>
	);
}
