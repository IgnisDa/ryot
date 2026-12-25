import { usePeriodCaption } from "@ryot-io/plugin-client-sdk/plugin";
import {
	joinMetadata,
	paginationItems,
	useDisplayText,
	useReportedPages,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import { ReportText, SegmentedControl, useMetricFormat } from "@ryot-io/plugin-ui-sdk";
import { RankingReport } from "@ryot-io/plugin-ui-sdk/charts";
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

function RankingKindResults(props: {
	readonly kind: RankingKind;
	readonly scope: AnalyticsScope;
	readonly onOpenWorkouts: (request: WorkoutDrillRequest) => void;
}) {
	const t = useT();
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

	const selection = firstPage?.reporting.selection;
	const open = (row: AnalyticsRankingRow) =>
		selection === undefined
			? undefined
			: () =>
					props.onOpenWorkouts({
						selection,
						title: row.name,
						filter: { kind, id: row.id },
						periodCaption: periodCaption(firstPage?.reporting.resolved.current ?? null),
					});

	return (
		<RankingReport
			result={result}
			headingLevel={2}
			caption={caption}
			title={text("client.analytics.rankings.heading", { kind })}
			formatValue={(value) => format.formatMetric(value, units("set"))}
			listLabel={text("client.analytics.rankings.list-label", { kind })}
			footer={
				kind === "targets" && items.length > 0 ? (
					<ReportText>
						<p className="text-label text-text-muted">{text("client.workout.half-sets-note")}</p>
					</ReportText>
				) : undefined
			}
			rows={items.map((row) => ({
				key: row.id,
				onOpen: open(row),
				label: displayText(row.name),
				value: rankedSets(kind, row),
				detail: joinMetadata(t, [
					format.formatMetric(row.workouts, units("workout")),
					...(row.exerciseOccurrences === row.workouts
						? []
						: [format.formatMetric(row.exerciseOccurrences, units("occurrence"))]),
				]),
			}))}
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
