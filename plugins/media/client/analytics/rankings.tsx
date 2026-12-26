import { usePeriodCaption, useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";
import {
	joinMetadata,
	paginationItems,
	useDisplayText,
	useReportedPages,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import { Button, Select, useMetricFormat } from "@ryot-io/plugin-ui-sdk";
import { RankingReport } from "@ryot-io/plugin-ui-sdk/charts";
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
			<Select
				choices={choices}
				value={mediaType ?? ""}
				className="w-full max-w-xs"
				label={text("analytics.rankings.type-label")}
				onChange={(value) => setMediaType(value === "" ? undefined : value)}
			/>
			<RankingResults input={props.input} mediaType={drillType} onDrill={props.onDrill} />
		</section>
	);
}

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
					title: text("analytics.records.all-title"),
					periodCaption: periodCaption(firstPage.reporting.resolved.current),
				};
	return (
		<RankingReport
			result={result}
			headingLevel={2}
			caption={loadedCaption}
			listLabel={text("analytics.rankings.list-label")}
			title={text("analytics.rankings.ranked-entities")}
			formatValue={(value) => format.formatMetric(value, units.entryUnit)}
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
						{text("analytics.records.view-all")}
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
			rows={rows.map((row) => {
				const request = requestFor(row);
				return {
					key: row.entityId,
					value: row.activeObservations ?? 0,
					label: displayText(rankedTitle(row, text)),
					onOpen: request === null ? undefined : () => props.onDrill(request),
					detail: joinMetadata(t, [
						t(row.label),
						...((row.titleCompletions ?? 0) === 0
							? []
							: [format.formatMetric(row.titleCompletions, units.completionUnit)]),
						...((row.episodeCompletions ?? 0) === 0
							? []
							: [format.formatMetric(row.episodeCompletions, units.episodeUnit)]),
					]),
				};
			})}
		/>
	);
}
