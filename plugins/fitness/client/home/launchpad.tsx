import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import { useFormatters, useRyot, useRyotQuery, useT } from "@ryot-io/plugin-client-sdk/react";
import type { ReportingCalendar, TimeZone } from "@ryot-io/plugin-kit/schema";
import { Button, buttonClassName, Card, MetricGrid } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";

import { fitnessRoute } from "../../shared/workout-editor-routes";
import type { WorkoutSummary } from "../../shared/workout-list-recipes";
import type { ActiveEditorDraft } from "../exercise/active-draft";
import { useFitnessMessages } from "../messages";
import { workoutEditorContextQuery } from "../workout-editor/context-query";
import { type WorkoutCard, workoutMetrics } from "../workouts/model";
import { workoutSummaryQuery } from "../workouts/queries";
import { buildWeekProgress, draftBanner } from "./model";
import { goalPreferencesTarget, HomeCard, MuscleList, QueryBody } from "./section";

export function ResumeBanner(props: {
	readonly now: number;
	readonly timeZone: TimeZone;
	readonly draft: ActiveEditorDraft;
}) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const t = useT();
	const client = useRyot();
	const banner = draftBanner(t, formatters, text, props.draft, props.now, props.timeZone);
	return (
		<Card
			role="region"
			aria-label={banner.title}
			className="flex flex-wrap items-center justify-between gap-3"
		>
			<div className="min-w-0">
				<p className="text-label text-text-muted">{banner.title}</p>
				<p className="truncate text-body font-semibold text-text">{props.draft.name}</p>
				<p className="text-label text-text-muted tabular-nums">{banner.detail}</p>
			</div>
			<Button onClick={() => client.navigation.push(fitnessRoute("/workout-editor"))}>
				<AppIcon name={props.draft.unsaved ? "chevron-right" : "play"} />
				{banner.resumeLabel}
			</Button>
		</Card>
	);
}

export function WeekGoalSection(props: {
	readonly now: number;
	readonly timeZone: TimeZone;
	readonly hasLiveDraft: boolean;
	readonly weekStart: ReportingCalendar["weekStart"];
}) {
	const text = useFitnessMessages();
	const { now, timeZone } = props;
	const context = useRyotQuery(workoutEditorContextQuery);
	const summary = useRyotQuery(workoutSummaryQuery, { timeZone, period: "7D" });
	const goal = context.data?.settings.weeklyWorkoutGoal ?? undefined;
	if (context.data !== undefined && goal === undefined) {
		return <SetGoalCard />;
	}
	if (goal === undefined || summary.data === undefined) {
		return (
			<HomeCard label={text("client.home.goal-label")} title={text("client.workouts.this-week")}>
				{context.data === undefined ? (
					<QueryBody result={context} noun="weekly_goal">
						{() => null}
					</QueryBody>
				) : (
					<QueryBody result={summary} noun="weekly_goal">
						{() => null}
					</QueryBody>
				)}
			</HomeCard>
		);
	}
	return (
		<WeekGoalCard
			now={now}
			goal={goal}
			summary={summary.data}
			hasLiveDraft={props.hasLiveDraft}
			calendar={{ timeZone, weekStart: props.weekStart }}
		/>
	);
}

export function LastWorkoutCard(props: { readonly card: WorkoutCard }) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const { card } = props;
	return (
		<HomeCard
			title={text("client.home.last-workout-title")}
			label={text("client.home.last-workout-title")}
			link={
				<PluginLink className={buttonClassName("link")} to={{ kind: "entity", entityId: card.id }}>
					{text("client.home.view")}
				</PluginLink>
			}
		>
			<div className="flex flex-col gap-0.5">
				<span className="text-heading font-semibold text-text">{card.name}</span>
				<span className="flex flex-wrap gap-x-3 text-label text-text-muted tabular-nums">
					<span>{card.day}</span>
					<span>{card.time}</span>
				</span>
			</div>
			<MetricGrid
				compact={false}
				variant="plain"
				metrics={workoutMetrics(text, formatters, card)}
			/>
			{card.muscles.length === 0 ? null : (
				<MuscleList names={card.muscles} more={card.moreMuscles} />
			)}
			<div className="flex flex-wrap gap-2">
				<PluginLink
					className={buttonClassName("secondary")}
					to={fitnessRoute(`/workouts/${encodeURIComponent(card.id)}/repeat`)}
				>
					<AppIcon name="rotate-ccw" />
					{text("client.home.repeat")}
				</PluginLink>
				<PluginLink
					className={buttonClassName("secondary")}
					to={fitnessRoute(`/workouts/${encodeURIComponent(card.id)}/create-template`)}
				>
					{text("client.home.save-as-template")}
				</PluginLink>
			</div>
		</HomeCard>
	);
}

function SetGoalCard() {
	const text = useFitnessMessages();
	return (
		<HomeCard label={text("client.home.goal-label")} title={text("client.home.setup.goal-title")}>
			<p className="text-label text-text-muted">{text("client.home.goal-description")}</p>
			<PluginLink
				to={goalPreferencesTarget}
				className={clsx(buttonClassName("secondary"), "self-start")}
			>
				{text("client.home.goal-choose")}
			</PluginLink>
		</HomeCard>
	);
}

function WeekGoalCard(props: {
	readonly now: number;
	readonly goal: number;
	readonly hasLiveDraft: boolean;
	readonly summary: WorkoutSummary;
	readonly calendar: ReportingCalendar;
}) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const { now, goal, summary, calendar } = props;
	const week = buildWeekProgress(formatters, text, { now, goal, summary, calendar });
	return (
		<HomeCard
			label={text("client.home.goal-label")}
			title={text("client.workouts.this-week")}
			link={
				<PluginLink to={goalPreferencesTarget} className={buttonClassName("link")}>
					{text("client.home.edit-goal")}
				</PluginLink>
			}
		>
			<p className="flex items-baseline gap-2">
				<span className="font-display text-display leading-none text-text tabular-nums">
					{week.done}
				</span>
				<span className="text-label text-text-muted">{text("client.home.of-goal", { goal })}</span>
			</p>
			<div className="grid grid-cols-7 gap-1.5">
				{week.days.map((day) => (
					<div key={day.key} className="flex flex-col items-center gap-1">
						<span
							className={clsx(
								"h-7 w-full rounded-md",
								day.trained ? "bg-chart-seq-4" : "bg-surface-2",
								day.isToday &&
									!day.trained &&
									"border-2 border-dashed border-border-emphasis bg-surface",
								day.isToday && props.hasLiveDraft && "border-2 border-solid border-accent",
							)}
						/>
						<span
							className={clsx(
								"text-micro text-text-muted",
								day.isToday && "font-semibold text-text",
							)}
						>
							{day.label}
						</span>
					</div>
				))}
			</div>
			<div className="flex items-end justify-between gap-3">
				<div className="flex flex-col gap-0.5 text-label text-text-muted">
					{week.streak > 1 ? (
						<span className="text-success">
							{text("client.workouts.summary.streak", { weeks: week.streak })}
						</span>
					) : null}
					<span>{text("client.home.goal-met", { weeks: 8, met: week.goalMet })}</span>
				</div>
				<div
					role="img"
					className="flex h-10 items-end gap-1"
					aria-label={text("client.home.weekly-chart", {
						weeks: 8,
						counts: formatters
							.list({ type: "conjunction" })
							.format(week.recent.map(({ count }) => formatters.number().format(count))),
					})}
				>
					{week.recent.map(({ key, count, metGoal }) => (
						<span
							key={key}
							style={{ height: `${Math.max(4, (count / week.peak) * 40)}px` }}
							className={clsx("w-2 rounded-xs", metGoal ? "bg-brand" : "bg-surface-3")}
						/>
					))}
				</div>
			</div>
		</HomeCard>
	);
}
