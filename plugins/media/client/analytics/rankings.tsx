import { PluginLink, usePeriodCaption, useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";
import {
	paginationItems,
	useDisplayText,
	useReportedPages,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	type MetricFormat,
	ReportText,
	Select,
	useMetricFormat,
} from "@ryot-io/plugin-ui-sdk";
import { RankingReport } from "@ryot-io/plugin-ui-sdk/charts";
import { type DataTableColumn, metricColumn } from "@ryot-io/plugin-ui-sdk/table";
import { useMemo, useState } from "react";

import { type MediaText, useMediaMessages } from "../messages";
import {
	type AnalyticsDrillMediaType,
	type MediaAnalyticsRanking,
	type RankingsRecordsProps,
	type RecordsDrillRequest,
	useAnalyticsUnits,
} from "./model";
import { mediaAnalyticsRankingQuery } from "./queries";

type RankingRow = MediaAnalyticsRanking["items"][number];

/**
 * A title whose entity no longer exists keeps its row until its fold settles; an app-store client
 * receives a restricted title without its name.
 */
const rankedTitle = (row: Pick<RankingRow, "name">, text: MediaText) =>
	row.name === null || row.name === "" ? text("summary.unavailable-title") : row.name;

type RankingDrill = {
	readonly onDrill: (request: RecordsDrillRequest) => void;
	readonly request: (
		row: Pick<RankingRow, "name" | "label" | "entityId" | "mediaType">,
	) => null | RecordsDrillRequest;
};
export function MediaAnalyticsRankings(props: RankingsRecordsProps) {
	const viewport = useRyotViewport();
	const t = useT();
	const text = useMediaMessages();
	const [mediaType, setMediaType] = useState<string>();
	const types = props.summary.current.types;
	const choices = [
		{ value: "", label: text("analytics.charts.all-media-types") },
		...types.map((row) => ({ label: t(row.label), value: row.mediaType })),
	];
	const selectedRow = types.find((row) => row.mediaType === mediaType);
	const drillType =
		selectedRow === undefined
			? undefined
			: { slug: selectedRow.mediaType, label: t(selectedRow.label) };
	return (
		<section
			aria-label={text("analytics.rankings.aria-label")}
			className={`flex min-w-0 flex-col ${viewport.compact ? "gap-3" : "gap-4"}`}
		>
			<header className="flex min-w-0 flex-wrap items-baseline justify-between gap-3">
				<div>
					<h2 className="text-heading font-semibold text-text">
						{text("analytics.rankings.title")}
					</h2>
					<ReportText>
						<p className="text-label text-text-muted">{text("analytics.rankings.description")}</p>
					</ReportText>
				</div>
				<Select
					choices={choices}
					value={mediaType ?? ""}
					className="w-full max-w-xs"
					label={text("analytics.rankings.type-label")}
					onChange={(value) => setMediaType(value === "" ? undefined : value)}
				/>
			</header>
			<RankingResults input={props.input} mediaType={drillType} onDrill={props.onDrill} />
		</section>
	);
}

const rankingColumns = (
	{ request, onDrill }: RankingDrill,
	t: ReturnType<typeof useT>,
	text: MediaText,
	units: ReturnType<typeof useAnalyticsUnits>,
	format: MetricFormat,
): DataTableColumn<RankingRow>[] => [
	{
		id: "name",
		header: text("property.name"),
		cell: (row) => (
			<PluginLink
				className="font-medium text-accent-text"
				to={{ kind: "entity", entityId: row.entityId }}
			>
				{rankedTitle(row, text)}
			</PluginLink>
		),
	},
	{
		id: "category",
		cell: (row) => t(row.label),
		cellClassName: "text-text-muted",
		header: text("analytics.table.category"),
	},
	metricColumn(
		format,
		"active",
		text("analytics.metric.activity-entries"),
		units.entryUnit,
		(row) => row.activeObservations,
	),
	metricColumn(
		format,
		"titles",
		text("analytics.metric.titles-completed"),
		units.titleUnit,
		(row) => row.titleCompletions,
	),
	metricColumn(
		format,
		"episodes",
		text("analytics.metric.episodes-finished"),
		units.episodeUnit,
		(row) => row.episodeCompletions,
	),
	{
		align: "end",
		id: "actions",
		report: false,
		header: <span className="sr-only">{text("analytics.rankings.actions")}</span>,
		cell: (row) => {
			const drill = request(row);
			return (
				<Button
					size="sm"
					variant="link"
					disabled={drill === null}
					onClick={() => {
						if (drill !== null) {
							onDrill(drill);
						}
					}}
					aria-label={text("analytics.rankings.view-records-label", {
						name: rankedTitle(row, text),
					})}
				>
					{text("analytics.rankings.view-records")}
				</Button>
			);
		},
	},
];

function RankingResults(props: {
	readonly input: RankingsRecordsProps["input"];
	readonly onDrill: RankingsRecordsProps["onDrill"];
	readonly mediaType: undefined | AnalyticsDrillMediaType;
}) {
	const periodCaption = usePeriodCaption();
	const t = useT();
	const text = useMediaMessages();
	const displayText = useDisplayText();
	const units = useAnalyticsUnits();
	const format = useMetricFormat();
	const result = useReportedPages(mediaAnalyticsRankingQuery, {
		...props.input,
		...(props.mediaType === undefined ? {} : { mediaType: props.mediaType.slug }),
	});
	const rows = useMemo(
		() =>
			paginationItems(
				result.pages,
				(page) => page.items,
				({ entityId }) => entityId,
			),
		[result.pages],
	);
	const firstPage = result.pages[0];
	const loadedCaption =
		firstPage === undefined
			? null
			: text("analytics.rankings.loaded", {
					count: rows.length,
					more: result.hasNextPage ? "more" : "all",
				});
	const requestFor = (
		row: Pick<RankingRow, "name" | "label" | "entityId" | "mediaType">,
	): null | RecordsDrillRequest => {
		if (firstPage === undefined) {
			return null;
		}
		return {
			activeOnly: true,
			entityId: row.entityId,
			title: rankedTitle(row, text),
			selection: firstPage.reporting.selection,
			mediaType: { slug: row.mediaType, label: t(row.label) },
			periodCaption: periodCaption(firstPage.reporting.resolved.current),
		};
	};
	const allRecordsRequest: null | RecordsDrillRequest =
		firstPage === undefined
			? null
			: {
					...(props.mediaType === undefined ? {} : { mediaType: props.mediaType }),
					activeOnly: false,
					selection: firstPage.reporting.selection,
					title: text("analytics.rankings.all-records"),
					periodCaption: periodCaption(firstPage.reporting.resolved.current),
				};
	return (
		<RankingReport
			rows={rows}
			result={result}
			headingLevel={3}
			caption={loadedCaption}
			getRowId={(row) => row.entityId}
			title={text("analytics.rankings.ranked-entities")}
			table={{
				label: text("analytics.rankings.table-label"),
				columns: rankingColumns(
					{ request: requestFor, onDrill: props.onDrill },
					t,
					text,
					units,
					format,
				),
			}}
			preview={{
				title: text("analytics.rankings.top-title"),
				value: (row) => row.activeObservations ?? 0,
				note: text("analytics.rankings.top-caption"),
				label: (row) => displayText(rankedTitle(row, text)),
				formatValue: (value) => format.formatMetric(value, units.entryUnit),
			}}
			footer={
				<div className="flex justify-end">
					<Button
						variant="secondary"
						disabled={allRecordsRequest === null}
						onClick={() => {
							if (allRecordsRequest !== null) {
								props.onDrill(allRecordsRequest);
							}
						}}
					>
						{text("analytics.rankings.all-records")}
					</Button>
				</div>
			}
			copy={{
				refresh: text("common.action.refresh"),
				empty: text("analytics.rankings.empty"),
				tryAgain: text("common.action.try-again"),
				loading: text("analytics.rankings.loading"),
				showMore: text("analytics.rankings.show-more"),
				refreshing: text("analytics.rankings.refreshing"),
				loadFailed: text("analytics.rankings.load-failed"),
				refreshFailed: text("analytics.rankings.refresh-failed"),
				appendFailed: text("analytics.rankings.load-more-failed"),
			}}
		/>
	);
}
