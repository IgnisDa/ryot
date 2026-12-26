import {
	addCalendarDays,
	localDateOf,
	roundHalfUp,
	type TimeZone,
} from "@ryot-io/plugin-kit/schema";
import { type DurationDraft, durationDraft } from "@ryot-io/plugin-ui-sdk";
import { resolveDateTimeInput, toDateTimeInput } from "@ryot-io/plugin-ui-sdk/datetime";

import {
	type MediaActivityDetailKey,
	mediaActivityDetailKeysFor,
	type MediaActivityDetails,
} from "../../../shared/activity-details";
import type { MediaActivityLogContext } from "../../../shared/activity-log-recipes";
import type { ConsumptionUnit, MediaItemUnit, MediaPosition } from "../../../shared/consumption";
import {
	type mediaActivityStatuses,
	MediaEpisodeBatchDetails,
} from "../../../shared/media-activity-operations";
import {
	episodeProgressUnit,
	type MediaActivityProfile,
} from "../../../shared/media-activity-profiles";

export type ActivityWhenKind = "now" | "date" | "unknown" | "yesterday";

export type MediaActivityStatus = (typeof mediaActivityStatuses)[number];

export type ActivityIntent = "status" | "episode" | "finished" | "progress";

export type ActivityDateTimeDraft = {
	readonly value: string;
	readonly original?: string;
	readonly occurrence?: string;
};

/** A local date and time in the user's time zone, written as an exact instant. */
export type ActivityTimeDraft = {
	readonly timeZone: TimeZone;
	readonly started: ActivityDateTimeDraft;
	readonly finished: ActivityDateTimeDraft;
};

export type ActivityDraft = DurationDraft & {
	readonly amount: string;
	readonly startedDay: string;
	readonly episodeId?: string;
	readonly finishedDay: string;
	readonly item?: MediaPosition;
	readonly intent: ActivityIntent;
	readonly when: ActivityWhenKind;
	/** Whether progress may be saved without an amount, which only marks the title as started. */
	readonly amountOptional: boolean;
	readonly status: MediaActivityStatus;
	readonly platform: readonly string[];
	readonly position: number | undefined;
	/** Whether a finish dated before the latest activity ends that run; unanswered until asked. */
	readonly endsRun: boolean | undefined;
	readonly consumedOn: readonly string[];
	readonly time: null | ActivityTimeDraft;
	readonly amountUnit: "unit" | "percent";
	readonly positionUnit: undefined | MediaItemUnit;
	readonly completionExtent: MediaActivityDetails["completionExtent"];
};

type PositionalLogger = Extract<MediaActivityProfile, { family: "positional" }>;

const WHOLE_NUMBER = /^\d+$/;

const DECIMAL_NUMBER = /^\d+(?:\.\d+)?$/;

export const INTENT_ORDER: Record<MediaActivityProfile["family"], readonly ActivityIntent[]> = {
	show: ["episode", "progress", "status"],
	flat: ["finished", "progress", "status"],
	podcast: ["episode", "progress", "status"],
	positional: ["progress", "finished", "status"],
};

/** What choosing `when` changes; Yesterday is a finish on the day before `today`. */
export const chosenWhen = (when: ActivityWhenKind, today: string): Partial<ActivityDraft> =>
	when === "yesterday"
		? { when, time: null, startedDay: "", finishedDay: addCalendarDays(today, -1) }
		: { when };

export const isDated = ({ when }: Pick<ActivityDraft, "when">) =>
	when === "date" || when === "yesterday";

const percentValue = (percent: string) => {
	const text = percent.trim();
	const value = text === "" ? Number.NaN : Number(text);
	return Number.isFinite(value) && value > 0 && value <= 100 ? value : undefined;
};

export const activityPositionTotal = (context: MediaActivityLogContext, unit: MediaItemUnit) =>
	context[unit];

export const positionLogUnit = (logger: PositionalLogger, unit: undefined | ConsumptionUnit) =>
	logger.units.find((candidate) => candidate === unit) ?? logger.units[0];

export const latestPositionIn = (context: MediaActivityLogContext, unit: ConsumptionUnit) =>
	context.position?.unit === unit ? context.position.position : 0;

/** The next entry in `unit`: one past the latest position in that unit, capped at its total. */
export const nextActivityPosition = (context: MediaActivityLogContext, unit: MediaItemUnit) => {
	const next = latestPositionIn(context, unit) + 1;
	const total = activityPositionTotal(context, unit);
	return total === null ? next : Math.min(next, total);
};

export const isEpisodic = (
	logger: MediaActivityProfile,
): logger is Extract<MediaActivityProfile, { family: "show" | "podcast" }> =>
	logger.family === "show" || logger.family === "podcast";

/** The unit a title's own progress counts in, or an episode's for titles followed by episode. */
export const activityProgressUnit = (logger: MediaActivityProfile) => {
	if (isEpisodic(logger)) {
		return episodeProgressUnit;
	}
	return logger.family === "flat" ? logger.progressUnit : undefined;
};

export const activityUnitTotal = (
	logger: MediaActivityProfile,
	context: MediaActivityLogContext,
) => {
	const unit = activityProgressUnit(logger);
	return unit === undefined ? null : context[unit.field];
};

export const unitAmount = (amount: string) => {
	const text = amount.trim();
	const value = text === "" ? Number.NaN : Number(text);
	return Number.isFinite(value) && value >= 0 ? value : undefined;
};

/** The amount in the other unit, or empty when it is unusable or the title's length is unknown. */
export const convertedAmount = (
	draft: ActivityDraft,
	amountUnit: ActivityDraft["amountUnit"],
	total: null | number,
) => {
	if (total === null) {
		return "";
	}
	if (amountUnit === "unit") {
		const percent = percentValue(draft.amount);
		return percent === undefined ? "" : String(Math.round((percent / 100) * total));
	}
	const amount = unitAmount(draft.amount);
	return amount === undefined || amount === 0 || amount > total
		? ""
		: String(Math.round((amount / total) * 10_000) / 100);
};

type ProgressUnit = NonNullable<ReturnType<typeof activityProgressUnit>>["unit"];

/** The amount a flat title's progress draft records, in the unit it was entered in. */
export const draftAmount = (
	logger: MediaActivityProfile,
	draft: ActivityDraft,
): {
	readonly progressPercent?: number;
	readonly position?: { readonly position: number; readonly unit: ProgressUnit };
} => {
	const unit = activityProgressUnit(logger);
	if (unit !== undefined && draft.amountUnit === "unit") {
		const position = unitAmount(draft.amount);
		return position === undefined ? {} : { position: { position, unit: unit.unit } };
	}
	const progressPercent = percentValue(draft.amount);
	return progressPercent === undefined ? {} : { progressPercent };
};

/** The amount fields showing `recorded`, empty in the title's own unit when nothing was recorded. */
export const amountFields = (
	logger: MediaActivityProfile,
	recorded: {
		readonly position: null | undefined | MediaPosition;
		readonly progressPercent: null | number | undefined;
	},
): Pick<ActivityDraft, "amount" | "amountUnit"> => {
	const unit = activityProgressUnit(logger);
	if (unit !== undefined && recorded.position?.unit === unit.unit) {
		return { amountUnit: "unit", amount: String(recorded.position.position) };
	}
	const percent = recorded.progressPercent ?? null;
	return percent === null
		? { amount: "", amountUnit: unit === undefined ? "percent" : "unit" }
		: { amountUnit: "percent", amount: String(roundHalfUp(percent, 2)) };
};

/** A title already under way is more often updated than finished. */
const initialIntent = (logger: MediaActivityProfile, context: MediaActivityLogContext) =>
	logger.family === "flat" && context.state === "in_progress"
		? "progress"
		: (INTENT_ORDER[logger.family][0] ?? "finished");

export const initialActivityDraft = (
	logger: MediaActivityProfile,
	context: MediaActivityLogContext,
	today: string,
): ActivityDraft => {
	const amount = amountFields(logger, context);
	const positionUnit =
		logger.family === "positional" ? positionLogUnit(logger, context.position?.unit) : undefined;
	const status = activityStatuses.find((value) => value !== context.state) ?? "backlog";
	return {
		status,
		time: null,
		when: "now",
		positionUnit,
		...durationDraft(context.timeSpent ?? undefined),
		platform: [],
		startedDay: "",
		consumedOn: [],
		endsRun: undefined,
		finishedDay: today,
		...amount,
		completionExtent: undefined,
		intent: initialIntent(logger, context),
		amountOptional: context.state !== "in_progress",
		position: positionUnit === undefined ? undefined : nextActivityPosition(context, positionUnit),
	};
};

const activityStatuses = [
	"backlog",
	"on_hold",
	"dropped",
] as const satisfies readonly MediaActivityStatus[];

/** Switches dated fields to local date and time inputs at the current time of day. */
export const addActivityTime = (
	draft: ActivityDraft,
	now: number,
	timeZone: TimeZone,
): Pick<ActivityDraft, "time"> => {
	const clock = toDateTimeInput(new Date(now).toISOString(), timeZone).slice(10);
	return {
		time: {
			timeZone,
			finished: { value: `${draft.finishedDay}${clock}` },
			started: { value: draft.startedDay === "" ? "" : `${draft.startedDay}${clock}` },
		},
	};
};

export const removeActivityTime = (
	draft: ActivityDraft,
): Pick<ActivityDraft, "time" | "startedDay" | "finishedDay"> => {
	const finished = draft.time?.finished.value.slice(0, 10) ?? "";
	return {
		time: null,
		finishedDay: finished === "" ? draft.finishedDay : finished,
		startedDay: draft.time?.started.value.slice(0, 10) ?? draft.startedDay,
	};
};

export const resolveActivityDateTime = (value: ActivityDateTimeDraft, timeZone: string) =>
	resolveDateTimeInput(value.value, value.original, value.occurrence, timeZone);

/** Whether the finish is dated before activity that already reopened or advanced the run. */
export const asksWhetherRunEnds = (
	draft: ActivityDraft,
	context: MediaActivityLogContext,
	timeZone: TimeZone,
) => {
	const latest = context.latestActivityAt;
	if (
		latest === null ||
		!isDated(draft) ||
		draft.item !== undefined ||
		draft.intent !== "finished" ||
		context.state !== "in_progress"
	) {
		return false;
	}
	if (draft.time === null) {
		return draft.finishedDay < localDateOf(latest, timeZone);
	}
	const { iso } = resolveActivityDateTime(draft.time.finished, draft.time.timeZone);
	return iso !== null && Date.parse(iso) < Date.parse(latest);
};

export const intentEvent = (draft: Pick<ActivityDraft, "item" | "intent" | "status">) => {
	if (draft.intent === "status") {
		return draft.status;
	}
	if (draft.intent === "progress") {
		return "progress";
	}
	return draft.item === undefined ? "complete" : "item-complete";
};

/**
 * The details the draft's record declares; an episode batch records those its entry accepts, and a
 * status alone consumes nothing to describe.
 */
export const activityDetailKeys = (
	draft: ActivityDraft,
	context: MediaActivityLogContext,
): readonly MediaActivityDetailKey[] =>
	draft.intent === "status"
		? []
		: mediaActivityDetailKeysFor(context.schemaSlug, intentEvent(draft)).filter(
				(key) => draft.intent !== "episode" || Object.hasOwn(MediaEpisodeBatchDetails.fields, key),
			);

export const parsePositionNumber = (unit: MediaItemUnit, text: string) =>
	(unit === "episodes" ? WHOLE_NUMBER : DECIMAL_NUMBER).test(text) ? Number(text) : undefined;
