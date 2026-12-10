import {
	addToCollectionAction,
	type BrowserResultsInput,
	EntityBrowserController,
} from "@ryot-io/plugin-client-sdk/browser";
import { usePageContext } from "@ryot-io/plugin-client-sdk/plugin";
import {
	paginationItems,
	PreferencesGate,
	useDisplayText,
	useFormatters,
	useRyot,
	useRyotQuery,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import type { ReportingCalendar, TimeZone } from "@ryot-io/plugin-kit/schema";
import { useMemo } from "react";

import { PLUGIN_PACKAGE_ID } from "../../../shared/plugin-identity";
import { fitnessRoute } from "../../../shared/workout-editor-routes";
import { DisplayPreferences } from "../../display-preferences";
import { useEntitledRange, useEntitlementRecheck } from "../../entitled-range";
import { useFitnessMessages } from "../../messages";
import { usePageNow } from "../../use-page-now";
import { WorkoutProcessing } from "../../workout-processing";
import { workoutFilterFields } from "../../workouts/filters";
import {
	buildWorkoutCards,
	groupByWeek,
	periodOptions,
	periodRange,
	weeksWindow,
	type WorkoutCard,
} from "../../workouts/model";
import {
	countWorkouts,
	readWorkoutIds,
	type WorkoutPage,
	workoutsQuery,
	workoutSummaryQuery,
	workoutWeeksQuery,
} from "../../workouts/queries";
import { WorkoutTable, WorkoutWeeks } from "../../workouts/results";
import { WorkoutSummarySection } from "../../workouts/summary";

export default function WorkoutsPage() {
	return (
		<WorkoutProcessing>
			<PreferencesGate>
				{({ timeZone, weekStart }) => <WorkoutsBody timeZone={timeZone} weekStart={weekStart} />}
			</PreferencesGate>
		</WorkoutProcessing>
	);
}

function WorkoutResults(props: {
	readonly now: Date;
	readonly timeZone: TimeZone;
	readonly weekStart: ReportingCalendar["weekStart"];
	readonly results: BrowserResultsInput<WorkoutPage>;
}) {
	return (
		<DisplayPreferences>
			{({ settings }) => <WorkoutCards {...props} imperial={settings.unitSystem === "imperial"} />}
		</DisplayPreferences>
	);
}

function SummaryLoader(props: ReportingCalendar & { readonly now: Date }) {
	const text = useFitnessMessages();
	const {
		select,
		options,
		range: period,
	} = useEntitledRange({
		free: "1M",
		preferred: "1M",
		rangeOf: periodRange,
		keys: periodOptions.map(({ key }) => key),
		label: (key) => text("client.workouts.period-short", { period: key }),
	});
	const summary = useRyotQuery(workoutSummaryQuery, { period, timeZone: props.timeZone });
	useEntitlementRecheck(summary.error);
	return (
		<DisplayPreferences>
			{({ settings }) => (
				<WorkoutSummarySection
					{...props}
					period={period}
					periods={options}
					summary={summary.data}
					onPeriodChange={select}
					isError={summary.isError}
					onRetry={summary.refetch}
					imperial={settings.unitSystem === "imperial"}
				/>
			)}
		</DisplayPreferences>
	);
}

function WorkoutCards(props: {
	readonly now: Date;
	readonly imperial: boolean;
	readonly timeZone: TimeZone;
	readonly weekStart: ReportingCalendar["weekStart"];
	readonly results: BrowserResultsInput<WorkoutPage>;
}) {
	const formatters = useFormatters();
	const { now, results, imperial, timeZone, weekStart } = props;
	const { items, pages, layout } = results;
	const comparisons = useMemo(
		() =>
			paginationItems(
				pages,
				(page) => page.comparisons,
				({ id }) => id,
			),
		[pages],
	);
	const cards = useMemo(
		() => buildWorkoutCards(formatters, { now, items, imperial, timeZone, weekStart, comparisons }),
		[formatters, items, comparisons, now, imperial, timeZone, weekStart],
	);
	const window = weeksWindow(cards);
	return layout === "table" || window === null ? (
		<WorkoutTable cards={cards} selection={results.selection} />
	) : (
		<WeekResults
			now={now}
			cards={cards}
			window={window}
			layout={layout}
			results={results}
			imperial={imperial}
			timeZone={timeZone}
			weekStart={weekStart}
		/>
	);
}

function WeekResults(props: {
	readonly now: Date;
	readonly imperial: boolean;
	readonly timeZone: TimeZone;
	readonly layout: "grid" | "list";
	readonly cards: readonly WorkoutCard[];
	readonly weekStart: ReportingCalendar["weekStart"];
	readonly results: BrowserResultsInput<WorkoutPage>;
	readonly window: { readonly endAt: string; readonly startAt: string };
}) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const t = useT();
	const { now, cards, imperial, timeZone, weekStart } = props;
	const weeks = useRyotQuery(workoutWeeksQuery, {
		timeZone,
		...props.window,
		filter: props.results.controls.filter,
		search: props.results.controls.searchText,
	});
	const sections = useMemo(
		() =>
			groupByWeek(t, formatters, text, {
				now,
				cards,
				imperial,
				timeZone,
				weekStart,
				totals: weeks.data ?? [],
			}),
		[t, formatters, text, now, cards, imperial, timeZone, weekStart, weeks.data],
	);
	return (
		<WorkoutWeeks sections={sections} layout={props.layout} selection={props.results.selection} />
	);
}

function WorkoutsBody({ timeZone, weekStart }: ReportingCalendar) {
	const ryot = useRyot();
	const text = useFitnessMessages();
	const { view } = usePageContext();
	const displayText = useDisplayText();
	const now = usePageNow();
	const filterFields = useMemo(
		() => workoutFilterFields(text, ryot.pluginIdentity(PLUGIN_PACKAGE_ID)),
		[ryot, text],
	);
	return (
		<EntityBrowserController
			sortChoices={[]}
			defaultLayout="grid"
			query={workoutsQuery}
			count={countWorkouts}
			identityKey="workouts"
			filterFields={filterFields}
			icon={view?.icon ?? "dumbbell"}
			layouts={["grid", "list", "table"]}
			emptyMessage={text("client.workouts.empty")}
			errorTitle={text("client.workouts.unavailable")}
			errorMessage={text("client.workouts.load-failed")}
			name={view ? displayText(view.name) : text("client.workouts.title")}
			noun={(count) => text("common.unit.count", { count, noun: "workout" })}
			selection={{ readIds: readWorkoutIds, actions: [addToCollectionAction(ryot)] }}
			renderSummary={() => <SummaryLoader now={now} timeZone={timeZone} weekStart={weekStart} />}
			renderResults={(results) => (
				<WorkoutResults now={now} results={results} timeZone={timeZone} weekStart={weekStart} />
			)}
			add={{
				searchesOnline: false,
				label: text("client.workouts.start"),
				open: () => ryot.navigation.push(fitnessRoute("/workouts/new")),
			}}
		/>
	);
}
