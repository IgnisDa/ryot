import { PluginLink, useRyotViewport } from "@ryot-app/plugin-client-sdk/plugin";
import {
	type Formatters,
	paginationItems,
	useFormatters,
	useReportedPages,
} from "@ryot-app/plugin-client-sdk/react";
import type { TimeZone } from "@ryot-app/plugin-kit/schema";
import {
	Card,
	Dialog,
	durationUnit,
	type MetricFormat,
	PagedReport,
	useMetricFormat,
} from "@ryot-app/plugin-ui-sdk";
import { formatReportingDateTime } from "@ryot-app/plugin-ui-sdk/charts";
import {
	DataTable,
	type DataTableColumn,
	dataTableHeaderCellClassName,
	metricColumn,
} from "@ryot-app/plugin-ui-sdk/table";
import { useMemo } from "react";

import { type FitnessText, useFitnessMessages } from "../messages";
import { analyticsWorkoutsQuery } from "./queries";
import type {
	AnalyticsDisplayPreferences,
	AnalyticsScope,
	WorkoutDrillRequest,
} from "./reporting-model";

const activeTimeUnit = durationUnit("seconds");

type DrillWorkout = {
	readonly id: string;
	readonly name: string;
	readonly startedAt: string;
	readonly activeDuration: null | number;
};

export function AnalyticsWorkoutDrill(props: {
	readonly compact: boolean;
	readonly onClose: () => void;
	readonly scope: AnalyticsScope;
	readonly request: WorkoutDrillRequest;
	readonly preferences: AnalyticsDisplayPreferences;
}) {
	const text = useFitnessMessages();
	const viewport = useRyotViewport();
	const result = useReportedPages(analyticsWorkoutsQuery, {
		...props.scope,
		selection: props.request.selection,
		...(props.request.filter === undefined ? {} : { filter: props.request.filter }),
	});
	const firstPage = result.pages[0];
	const items = useMemo(
		() =>
			paginationItems(
				result.pages,
				(page) => page.items,
				({ id }) => id,
			),
		[result.pages],
	);
	const caption =
		result.pages.length === 0
			? null
			: text(
					result.hasNextPage
						? "client.analytics.drill.loaded-more"
						: "client.analytics.drill.loaded",
					{ count: items.length },
				);
	const title = text("client.analytics.drill.title", {
		title: props.request.title,
		period: props.request.periodCaption,
	});

	return (
		<Dialog
			size="md"
			title={title}
			onClose={props.onClose}
			safeAreaBottom={viewport.safeAreaBottom}
			placement={props.compact ? "sheet" : "center"}
			closeLabel={text("client.analytics.drill.close", { title: props.request.title })}
		>
			<section
				className="flex min-w-0 flex-col gap-3"
				aria-label={text("client.analytics.drill.section-label", { title: props.request.title })}
			>
				<PagedReport
					report={false}
					result={result}
					caption={caption}
					empty={items.length === 0}
					copy={{
						refresh: text("common.action.refresh"),
						tryAgain: text("common.action.try-again"),
						empty: text("client.analytics.drill.empty"),
						loading: text("client.analytics.drill.loading"),
						showMore: text("client.analytics.drill.show-more"),
						refreshing: text("client.analytics.drill.refreshing"),
						loadFailed: text("client.analytics.drill.load-failed"),
						appendFailed: text("client.analytics.drill.append-failed"),
						refreshFailed: text("client.analytics.drill.refresh-failed"),
					}}
				>
					{firstPage === undefined ? null : (
						<WorkoutTable items={items} timeZone={firstPage.reporting.resolved.timeZone} />
					)}
				</PagedReport>
			</section>
		</Dialog>
	);
}

const workoutColumns = (
	format: MetricFormat,
	formatters: Formatters,
	text: FitnessText,
	timeZone: TimeZone,
): DataTableColumn<DrillWorkout>[] => [
	{
		id: "workout",
		cellClassName: "px-3 py-2.5",
		headerClassName: dataTableHeaderCellClassName,
		header: text("client.workouts.column-workout"),
		cell: (workout) => (
			<PluginLink
				className="font-medium text-accent-text"
				to={{ kind: "entity", entityId: workout.id }}
			>
				{workout.name}
			</PluginLink>
		),
	},
	{
		id: "started",
		header: text("browse.field.started"),
		cellClassName: "px-3 py-2.5 text-text-muted",
		headerClassName: dataTableHeaderCellClassName,
		cell: (workout) => (
			<time dateTime={workout.startedAt}>
				{formatReportingDateTime(formatters, workout.startedAt, timeZone)}
			</time>
		),
	},
	metricColumn(
		format,
		"active-duration",
		text("client.workout.active-duration"),
		activeTimeUnit,
		(workout) => workout.activeDuration,
	),
];

function WorkoutTable(props: {
	readonly timeZone: TimeZone;
	readonly items: readonly DrillWorkout[];
}) {
	const text = useFitnessMessages();
	const format = useMetricFormat();
	const formatters = useFormatters();
	return (
		<Card padding="none" className="overflow-x-auto">
			<DataTable
				data={props.items}
				getRowId={(workout) => workout.id}
				rowClassName="border-t border-border"
				aria-label={text("client.analytics.drill.table-label")}
				className="w-full min-w-125 border-collapse text-sm tabular-nums"
				columns={workoutColumns(format, formatters, text, props.timeZone)}
			/>
		</Card>
	);
}
