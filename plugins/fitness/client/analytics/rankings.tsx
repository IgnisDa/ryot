import { usePeriodCaption } from "@ryot-io/plugin-client-sdk/plugin";
import {
	paginationItems,
	useDisplayText,
	useReportedPages,
} from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	type MetricFormat,
	ReportText,
	SegmentedControl,
	useMetricFormat,
} from "@ryot-io/plugin-ui-sdk";
import { RankingReport } from "@ryot-io/plugin-ui-sdk/charts";
import { type DataTableColumn, metricColumn } from "@ryot-io/plugin-ui-sdk/table";
import { useMemo, useState } from "react";

import { type FitnessText, useCountUnits, useFitnessMessages } from "../messages";
import { analyticsRankingQuery } from "./queries";
import type { AnalyticsRankingRow, AnalyticsScope, WorkoutDrillRequest } from "./reporting-model";

type RankingKind = "targets" | "exercises" | "equipment";

const rankingKindOptions = (text: FitnessText) =>
	[
		{
			value: "targets",
			label: text("client.analytics.rankings.kind-targets"),
			content: text("client.analytics.rankings.kind-targets"),
		},
		{ value: "exercises", label: text("property.exercises"), content: text("property.exercises") },
		{
			value: "equipment",
			label: text("client.analytics.rankings.kind-equipment"),
			content: text("client.analytics.rankings.kind-equipment"),
		},
	] as const;

type RankingDrill = {
	readonly kind: RankingKind;
	readonly periodCaption: string;
	readonly selection: undefined | AnalyticsScope["selection"];
	readonly onOpenWorkouts: (request: WorkoutDrillRequest) => void;
};

export function AnalyticsRankings(props: {
	readonly compact: boolean;
	readonly scope: AnalyticsScope;
	readonly onOpenWorkouts: (request: WorkoutDrillRequest) => void;
}) {
	const text = useFitnessMessages();
	const [kind, setKind] = useState<RankingKind>("targets");
	return (
		<section
			aria-label={text("client.analytics.rankings.label")}
			className={`flex min-w-0 flex-col ${props.compact ? "gap-3" : "gap-4"}`}
		>
			<SegmentedControl
				fill
				value={kind}
				onChange={setKind}
				options={rankingKindOptions(text)}
				label={text("client.analytics.rankings.kind-label")}
			/>
			<RankingKindResults
				key={kind}
				kind={kind}
				scope={props.scope}
				onOpenWorkouts={props.onOpenWorkouts}
			/>
		</section>
	);
}

const rankedSets = (kind: RankingKind, row: AnalyticsRankingRow) =>
	kind === "targets" ? row.weightedSets : row.sets;

const rankingColumns = (
	{ kind, selection, onOpenWorkouts, periodCaption: caption }: RankingDrill,
	format: MetricFormat,
	text: FitnessText,
	units: ReturnType<typeof useCountUnits>,
): DataTableColumn<AnalyticsRankingRow>[] => [
	{ id: "name", cell: (row) => row.name, header: text("table-column.name") },
	metricColumn(format, "sets", text("property.sets"), units("set"), (row) => rankedSets(kind, row)),
	metricColumn(
		format,
		"occurrences",
		text("client.analytics.rankings.column-occurrences"),
		units("occurrence"),
		(row) => row.exerciseOccurrences,
	),
	metricColumn(
		format,
		"workouts",
		text("client.analytics.rankings.column-workouts"),
		units("workout"),
		(row) => row.workouts,
	),
	{
		align: "end",
		id: "actions",
		report: false,
		header: <span className="sr-only">{text("client.measurements.column-actions")}</span>,
		cell: (row) => (
			<Button
				size="sm"
				variant="link"
				disabled={selection === undefined}
				aria-label={text("client.analytics.rankings.view-workouts-label", { name: row.name })}
				onClick={() => {
					if (selection !== undefined) {
						onOpenWorkouts({
							selection,
							title: row.name,
							periodCaption: caption,
							filter: { kind, id: row.id },
						});
					}
				}}
			>
				{text("client.analytics.rankings.view-workouts")}
			</Button>
		),
	},
];

function RankingKindResults(props: {
	readonly kind: RankingKind;
	readonly scope: AnalyticsScope;
	readonly onOpenWorkouts: (request: WorkoutDrillRequest) => void;
}) {
	const displayText = useDisplayText();
	const text = useFitnessMessages();
	const units = useCountUnits();
	const periodCaption = usePeriodCaption();
	const format = useMetricFormat();
	const { kind, scope } = props;
	const result = useReportedPages(analyticsRankingQuery, { ...scope, kind });
	const items = useMemo(
		() =>
			paginationItems(
				result.pages,
				(page) => page.items,
				({ id }) => id,
			),
		[result.pages],
	);
	const firstPage = result.pages[0];
	const caption =
		firstPage === undefined
			? null
			: text(
					result.hasNextPage
						? "client.analytics.rankings.count-loaded-more"
						: "client.analytics.rankings.count-loaded",
					{ kind, count: items.length },
				);

	return (
		<RankingReport
			rows={items}
			result={result}
			headingLevel={2}
			caption={caption}
			getRowId={(row) => row.id}
			title={text("client.analytics.rankings.heading", { kind })}
			footer={
				kind === "targets" && items.length > 0 ? (
					<ReportText>
						<p className="text-label text-text-muted">{text("client.workout.half-sets-note")}</p>
					</ReportText>
				) : undefined
			}
			table={{
				label: text("client.analytics.rankings.table-label", { kind }),
				columns: rankingColumns(
					{
						kind,
						onOpenWorkouts: props.onOpenWorkouts,
						selection: firstPage?.reporting.selection,
						periodCaption: periodCaption(firstPage?.reporting.resolved.current ?? null),
					},
					format,
					text,
					units,
				),
			}}
			preview={{
				value: (row) => rankedSets(kind, row),
				label: (row) => displayText(row.name),
				title: text("client.analytics.rankings.preview-title"),
				empty: text("client.analytics.rankings.preview-empty"),
				formatValue: (value) => format.formatMetric(value, units("set")),
				note: items.length > 10 ? text("client.analytics.rankings.preview-note") : null,
			}}
			copy={{
				refresh: text("common.action.refresh"),
				tryAgain: text("common.action.try-again"),
				loading: text("client.analytics.rankings.loading"),
				refreshing: text("client.analytics.rankings.refreshing"),
				empty: text("client.analytics.rankings.empty", { kind }),
				showMore: text("client.analytics.rankings.show-more", { kind }),
				loadFailed: text("client.analytics.rankings.load-failed", { kind }),
				appendFailed: text("client.analytics.rankings.append-failed", { kind }),
				refreshFailed: text("client.analytics.rankings.refresh-failed", { kind }),
			}}
		/>
	);
}
