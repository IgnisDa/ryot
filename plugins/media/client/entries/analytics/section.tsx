import {
	type AnalyticsSectionProps,
	PluginLink,
	useDrillRequest,
	usePeriodCaption,
	useRyotViewport,
} from "@ryot-io/plugin-client-sdk/plugin";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	buttonClassName,
	EmptyState,
	QueryStatus,
	ReportProvider,
	StatusMessage,
	Tabs,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { useState } from "react";

import { MediaAnalyticsCharts } from "../../analytics/charts";
import type {
	MediaAnalyticsProcessing,
	RecordsDrillRequest,
	SummaryChartsProps,
} from "../../analytics/model";
import { mediaAnalyticsSummaryQuery, mediaRecordedQuery } from "../../analytics/queries";
import { MediaAnalyticsRankings } from "../../analytics/rankings";
import { MediaAnalyticsRecords } from "../../analytics/records";
import { MediaAnalyticsSummary } from "../../analytics/summary";
import { AddTitleMenu } from "../../home/add-title";
import { useMediaMessages } from "../../messages";
import { shortVideoAppsQuery } from "../../short-videos/queries";
import { ShortVideoTrend } from "../../short-videos/trend";

type AnalyticsTab = "charts" | "rankings";

export default function MediaAnalyticsSection(props: AnalyticsSectionProps) {
	const { compact } = useRyotViewport();
	const summary = useRyotQuery(mediaAnalyticsSummaryQuery, props);
	const [tab, setTab] = useState<AnalyticsTab>("charts");
	const recorded = useRyotQuery(mediaRecordedQuery);
	if (recorded.data === false) {
		return <NothingRecorded />;
	}
	return (
		<QueryStatus query={summary} onRetry={summary.refetch}>
			{(data) => (
				<div className={compact ? "grid min-w-0 gap-4" : "grid min-w-0 gap-6"}>
					<ProcessingNotice processing={data.processing} />
					<MediaAnalyticsContent
						tab={tab}
						input={props}
						summary={data}
						compact={compact}
						onTabChange={setTab}
					/>
				</div>
			)}
		</QueryStatus>
	);
}

/** Nothing until a short video was recorded, whatever the period. */
function ShortVideoAnalytics({ input }: { readonly input: AnalyticsSectionProps }) {
	const apps = useRyotQuery(shortVideoAppsQuery);
	if (apps.data === undefined) {
		return apps.isError ? <QueryStatus query={apps} onRetry={apps.refetch} /> : null;
	}
	return apps.data.length === 0 ? null : <ShortVideoTrend period={input} apps={apps.data} />;
}

function ProcessingNotice(props: { readonly processing: MediaAnalyticsProcessing }) {
	const text = useMediaMessages();
	if (props.processing === "pending") {
		return <StatusMessage tone="pending">{text("analytics.processing.pending")}</StatusMessage>;
	}
	return props.processing === "failed" ? (
		<StatusMessage tone="error">{text("analytics.processing.failed")}</StatusMessage>
	) : null;
}

function NothingRecorded() {
	const text = useMediaMessages();
	return (
		<ReportProvider report={null}>
			<EmptyState
				title={text("analytics.section.empty-title")}
				icon={<AppIcon size="lg" name="chart-column" />}
				action={
					<>
						<AddTitleMenu variant="button" />
						<PluginLink
							className={buttonClassName("secondary")}
							to={{ kind: "kernel-page", page: "import-data" }}
						>
							{text("home.first-run.import")}
						</PluginLink>
					</>
				}
			/>
		</ReportProvider>
	);
}

function MediaAnalyticsContent(props: {
	readonly compact: boolean;
	readonly tab: AnalyticsTab;
	readonly input: AnalyticsSectionProps;
	readonly summary: SummaryChartsProps["summary"];
	readonly onTabChange: (value: AnalyticsTab) => void;
}) {
	const periodCaption = usePeriodCaption();
	const text = useMediaMessages();
	const [request, setRequest] = useDrillRequest<RecordsDrillRequest>(props.input);
	const childProps: SummaryChartsProps = {
		input: props.input,
		onDrill: setRequest,
		summary: props.summary,
	};
	const openAllRecords = () =>
		setRequest({
			title: text("analytics.records.all-title"),
			selection: props.summary.reporting.selection,
			periodCaption: periodCaption(props.summary.reporting.resolved.current),
		});
	return (
		<div className={props.compact ? "grid min-w-0 gap-4" : "grid min-w-0 gap-6"}>
			<MediaAnalyticsSummary {...childProps} />
			<Tabs
				value={props.tab}
				onChange={props.onTabChange}
				label={text("analytics.section.tabs-label")}
				className={props.compact ? "gap-4" : "gap-6"}
				actions={
					<Button variant="link" onClick={openAllRecords}>
						{text("analytics.records.view-all")}
					</Button>
				}
				options={[
					{ value: "charts", label: text("analytics.section.tab-charts") },
					{ value: "rankings", label: text("analytics.rankings.title") },
				]}
			>
				{props.tab === "charts" ? (
					<div className="grid min-w-0 gap-4">
						<MediaAnalyticsCharts {...childProps} />
						<ShortVideoAnalytics input={props.input} />
					</div>
				) : (
					<MediaAnalyticsRankings {...childProps} />
				)}
			</Tabs>
			{request === null ? null : (
				<MediaAnalyticsRecords
					request={request}
					input={props.input}
					onClose={() => setRequest(null)}
				/>
			)}
		</div>
	);
}
