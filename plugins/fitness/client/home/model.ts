import type { Formatters } from "@ryot-io/plugin-client-sdk/react";
import {
	localDateOf,
	type ReportingCalendar,
	startOfCalendarUnit,
	type TimeZone,
} from "@ryot-io/plugin-kit/schema";
import { formatDate, formatDaysAgo } from "@ryot-io/plugin-ui-sdk/datetime";

import { countMuscleSets } from "../../shared/fitness-metrics";
import type {
	HomePersonalBest,
	HomeTemplate,
	MuscleActivity,
	StartChoices,
} from "../../shared/home-recipes";
import type { WorkoutExerciseTargets, WorkoutSummary } from "../../shared/workout-list-recipes";
import type { ActiveEditorDraft } from "../exercise/active-draft";
import { daysSince, personalBestTitle } from "../exercise/details-model";
import { formatValue } from "../measurements/model";
import type { FitnessText } from "../messages";
import { type FitnessT, formatSetMain, joinMeta, parseDate } from "../workout/format";
import {
	buildHeatmap,
	countLabel,
	describeDuration,
	durationOf,
	yearUnless,
} from "../workouts/model";

const WEEKS_SHOWN = 8;
const TEMPLATE_MUSCLES = 3;
export const RECENT_DAYS = 30;

export const lastWorkoutPhrase = (
	formatters: Formatters,
	text: FitnessText,
	startedAt: null | string,
	now: number,
	timeZone: TimeZone,
) => {
	const days = daysSince(startedAt, now, timeZone);
	return days === null
		? null
		: text("client.home.last-workout", { ago: formatDaysAgo(formatters, days) });
};

export const buildWeekProgress = (
	formatters: Formatters,
	text: FitnessText,
	input: {
		readonly now: number;
		readonly summary: WorkoutSummary;
		readonly goal: number | undefined;
		readonly calendar: ReportingCalendar;
	},
) => {
	const { now, goal, summary, calendar } = input;
	const { timeZone, weekStart } = calendar;
	const { weeks, streak } = buildHeatmap(formatters, summary, now, calendar);
	const counts = new Map<string, number>();
	for (const day of summary.days) {
		const key = startOfCalendarUnit(localDateOf(day.at, timeZone), "week", weekStart);
		counts.set(key, (counts.get(key) ?? 0) + day.workouts);
	}
	const today = localDateOf(now, timeZone);
	const current = weeks.at(-1);
	const recent = weeks.slice(-WEEKS_SHOWN - 1, -1).map(({ key }) => {
		const count = counts.get(key) ?? 0;
		return { key, count, metGoal: goal !== undefined && count >= goal };
	});
	return {
		streak,
		recent,
		goalMet: recent.filter(({ metGoal }) => metGoal).length,
		done: current === undefined ? 0 : (counts.get(current.key) ?? 0),
		peak: Math.max(goal ?? 0, 1, ...recent.map(({ count }) => count)),
		days: (current?.cells ?? []).map(({ key, level }) => ({
			key,
			isToday: key === today,
			trained: level !== null && level > 0,
			label:
				key === today
					? text("client.home.today")
					: formatters
							.dateTime({ timeZone: "UTC", weekday: "short" })
							.format(new Date(`${key}T00:00:00.000Z`)),
		})),
	};
};

export const muscleBands = ["cold", "stale", "fresh", "recent"] as const;

export type MuscleBand = (typeof muscleBands)[number];

const bandOf = (days: null | number): MuscleBand => {
	if (days === null || days >= 14) {
		return "cold";
	}
	if (days >= 6) {
		return "stale";
	}
	return days >= 3 ? "fresh" : "recent";
};

export const buildMuscleTiles = (
	text: FitnessText,
	activity: readonly MuscleActivity[],
	now: number,
	timeZone: TimeZone,
) =>
	activity.map(({ id, name, weeklySets, lastTrainedAt }) => {
		const days = daysSince(lastTrainedAt, now, timeZone);
		return {
			id,
			name,
			band: bandOf(days),
			sets:
				weeklySets === 0 ? text("client.home.muscle-no-sets") : countLabel(text, "set", weeklySets),
			days:
				days === null
					? text("client.home.muscle-never")
					: text("client.home.muscle-days", { days }),
		};
	});

export const buildTemplateCards = (
	t: FitnessT,
	formatters: Formatters,
	text: FitnessText,
	input: {
		readonly now: number;
		readonly timeZone: TimeZone;
		readonly templates: readonly HomeTemplate[];
		readonly targets: readonly WorkoutExerciseTargets[];
	},
) => {
	const targets = new Map(input.targets.map(({ id, targets: items }) => [id, items]));
	return input.templates.map((template) => {
		const startedAt = template.lastWorkout?.startedAt ?? null;
		const days = daysSince(startedAt, input.now, input.timeZone);
		const muscles = countMuscleSets(
			template.exerciseIds.map((id) => ({ sets: 1, targets: targets.get(id) ?? [] })),
			formatters.compareText,
		).map(({ name }) => name);
		const took = template.lastWorkout === null ? null : durationOf(template.lastWorkout);
		return {
			id: template.id,
			name: template.name,
			muscles: muscles.slice(0, TEMPLATE_MUSCLES),
			moreMuscles: Math.max(0, muscles.length - TEMPLATE_MUSCLES),
			last:
				days === null
					? text("client.home.never-done")
					: text("client.home.last-done", { ago: formatDaysAgo(formatters, days) }),
			meta: joinMeta(t, [
				countLabel(text, "exercise", template.exerciseCount),
				took === null
					? null
					: text("client.home.last-took", { took: describeDuration(formatters, text, took).value }),
			]),
		};
	});
};

const START_TEMPLATES = 3;
const START_ROWS = 4;

/** Up to four ways to start: templates first, always leaving room for the latest free workout. */
export const buildStartChoices = (
	t: FitnessT,
	formatters: Formatters,
	text: FitnessText,
	input: StartChoices & { readonly now: number; readonly timeZone: TimeZone },
) => {
	const lastDone = (at: null | string) => {
		const days = daysSince(at, input.now, input.timeZone);
		return days === null
			? null
			: text("client.home.last-done", { ago: formatDaysAgo(formatters, days) });
	};
	const names = new Set<string>();
	const workouts = input.workouts.filter(({ name }) => {
		const seen = names.has(name);
		names.add(name);
		return !seen;
	});
	const templates = input.templates.slice(0, workouts.length === 0 ? START_ROWS : START_TEMPLATES);
	return [
		...templates.map((template) => ({
			icon: "play",
			key: template.id,
			name: template.name,
			path: `/templates/${encodeURIComponent(template.id)}/start`,
			detail: joinMeta(t, [
				countLabel(text, "exercise", template.exerciseCount),
				lastDone(template.lastDoneAt),
			]),
		})),
		...workouts
			.slice(0, START_ROWS - templates.length)
			.map((workout) => ({
				key: workout.id,
				icon: "rotate-ccw",
				name: workout.name,
				path: `/workouts/${encodeURIComponent(workout.id)}/repeat`,
				detail: joinMeta(t, [text("client.home.repeat"), lastDone(workout.lastDoneAt)]),
			})),
	];
};

export const buildPersonalBests = (
	t: FitnessT,
	formatters: Formatters,
	text: FitnessText,
	input: {
		readonly now: number;
		readonly imperial: boolean;
		readonly timeZone: TimeZone;
		readonly items: readonly HomePersonalBest[];
	},
) => {
	const { now, imperial, timeZone } = input;
	const currentYear = localDateOf(now, timeZone).slice(0, 4);
	return input.items.map((item) => {
		const occurred = new Date(item.occurredAt);
		const sameYear = localDateOf(occurred, timeZone).startsWith(currentYear);
		return {
			id: item.id,
			name: item.exerciseName,
			exerciseId: item.exerciseId,
			value: formatSetMain(t, formatters, text, item.exerciseKind, item, imperial),
			badge: formatters
				.list({ type: "conjunction" })
				.format(item.personalBests.map((type) => personalBestTitle(text, type))),
			when: formatters
				.dateTime({
					timeZone,
					day: "numeric",
					month: "short",
					weekday: "short",
					...yearUnless(sameYear),
				})
				.format(occurred),
		};
	});
};

export const draftBanner = (
	t: FitnessT,
	formatters: Formatters,
	text: FitnessText,
	draft: ActiveEditorDraft,
	now: number,
	timeZone: TimeZone,
) => {
	const sets = text("client.home.draft-sets-confirmed", {
		total: draft.totalSets,
		confirmed: draft.confirmedSets,
	});
	const started = parseDate(draft.startedAt ?? null);
	if (draft.unsaved) {
		return {
			title: text("client.home.draft-unsaved-title"),
			resumeLabel: text("client.home.draft-unsaved-open"),
			detail: draft.mode.kind === "live" ? sets : countLabel(text, "set", draft.totalSets),
		};
	}
	if (draft.mode.kind === "live") {
		const minutes =
			started === null ? null : Math.max(0, Math.floor((now - started.getTime()) / 60_000));
		return {
			title: text("client.home.draft-live-title"),
			resumeLabel: text("client.home.draft-live-resume"),
			detail: joinMeta(t, [
				started === null
					? null
					: text("client.home.draft-started", {
							time: formatDate(formatters, "time", started.getTime(), timeZone),
						}),
				minutes === null ? null : text("client.home.draft-elapsed", { minutes }),
				sets,
			]),
		};
	}
	return {
		detail: countLabel(text, "set", draft.totalSets),
		resumeLabel: text("client.home.draft-edit-resume"),
		title:
			draft.mode.kind === "historical"
				? text("client.home.draft-editing-workout")
				: text("client.home.draft-editing-template"),
	};
};

export const setupSteps = (
	text: FitnessText,
	input: { readonly goalSet: boolean; readonly hasMetric: boolean; readonly hasTemplate: boolean },
) => [
	{
		key: "goal",
		done: input.goalSet,
		title: text("client.home.setup.goal-title"),
		action: text("client.home.setup.goal-action"),
	},
	{
		key: "template",
		done: input.hasTemplate,
		hint: text("client.home.setup.template-hint"),
		title: text("client.home.setup.template-title"),
		action: text("client.home.setup.template-action"),
	},
	{
		key: "metric",
		done: input.hasMetric,
		hint: text("client.home.setup.metric-hint"),
		title: text("client.home.setup.metric-title"),
		action: text("client.measurements.add-metric"),
	},
];

export const loggedPhrase = (
	formatters: Formatters,
	text: FitnessText,
	latestAt: null | string,
	now: number,
	timeZone: TimeZone,
) => {
	if (latestAt === null) {
		return text("client.home.not-logged");
	}
	const days = daysSince(latestAt, now, timeZone);
	return text("client.home.last-logged", {
		when:
			days !== null && days <= RECENT_DAYS
				? formatDaysAgo(formatters, days)
				: formatDate(formatters, "date", latestAt, timeZone),
	});
};

export const measurementValue = (
	formatters: Formatters,
	text: FitnessText,
	value: null | number,
	unit: null | string,
) => (value === null ? "—" : formatValue(formatters, text, value, unit));
