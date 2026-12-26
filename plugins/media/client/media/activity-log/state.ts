import { type Formatters, localDay } from "@ryot-io/plugin-client-sdk/react";
import { Option, Schema } from "@ryot-io/plugin-kit/effect";
import type { DisplayText, LocalMessage } from "@ryot-io/plugin-kit/messages";
import { roundHalfUp } from "@ryot-io/plugin-kit/schema";
import {
	type DurationDraft,
	durationDraft,
	formatDuration,
	parseDuration,
} from "@ryot-io/plugin-ui-sdk";
import { resolveDateTimeInput, toDateTimeInput } from "@ryot-io/plugin-ui-sdk/datetime";

import {
	type MediaActivityDetailKey,
	mediaActivityDetailKeysFor,
	MediaActivityDetails,
	type MediaActivityDetailsPatch,
	mediaActivityDetailsPatch,
} from "../../../shared/activity-details";
import type { MediaActivityLogContext } from "../../../shared/activity-log-recipes";
import {
	type ConsumptionUnit,
	type MediaItemUnit,
	MediaPosition,
	mediaPositionError,
	sameMediaPosition,
} from "../../../shared/consumption";
import type { EpisodeLifecycleState } from "../../../shared/lifecycle-expressions";
import {
	type MediaActivityEntry,
	type MediaActivityLogInput,
	type MediaActivityPatch,
	type mediaActivityStatuses,
	type MediaActivityWhen,
	MediaEpisodeBatchDetails,
	type MediaEventSnapshot,
} from "../../../shared/media-activity-operations";
import {
	type ActivityVerb,
	episodeProgressUnit,
	type MediaActivityProfile,
	mediaActivityProfiles,
	mediaItemUnits,
} from "../../../shared/media-activity-profiles";
import { catalogMessage } from "../../../shared/messages.generated";
import type { MediaText, MediaTitleKind } from "../../messages";
import type { MediaActivityEventRef } from "../activity-timeline";

export type ActivityEntryDraft = EntryDraftShape<MediaActivityEntry>;

export type ActivityWhenKind = "now" | "date" | "unknown" | "yesterday";

export type MediaActivityLogger = MediaActivityProfile & { readonly copy: MediaActivityLogCopy };

/** A local date and time in the user's time zone, written as an exact instant. */
export type ActivityTimeDraft = {
	readonly timeZone: string;
	readonly started: ActivityDateTimeDraft;
	readonly finished: ActivityDateTimeDraft;
};

export type ActivityEpisode = {
	readonly id: string;
	readonly name: string;
	readonly episodeNumber: number;
	readonly runtime: null | number;
	readonly seasonNumber: null | number;
	readonly state: EpisodeLifecycleState;
	readonly position: null | MediaPosition;
	readonly progressPercent: null | number;
};

export const mediaActivityLogger = (
	entitySchemaSlug: keyof typeof mediaActivityProfiles,
	copy: MediaActivityLogCopy,
): MediaActivityLogger => ({ ...mediaActivityProfiles[entitySchemaSlug], copy });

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

export const isSubmitting = (state: { readonly status: string }) =>
	state.status === "sending" || state.status === "accepted";

type MediaActivityStatus = (typeof mediaActivityStatuses)[number];

type ActivityIntent = "status" | "episode" | "finished" | "progress";

type PositionalLogger = Extract<MediaActivityLogger, { family: "positional" }>;

type MediaActivityLogCopy = { readonly verb: ActivityVerb; readonly kind: MediaTitleKind };

type ActivityDateTimeDraft = {
	readonly value: string;
	readonly original?: string;
	readonly occurrence?: string;
};

type EntryDraftShape<Entry> = Entry extends { readonly when: MediaActivityWhen }
	? Omit<Entry, "when"> & { readonly when: ActivityWhenDraft }
	: "when" extends keyof Entry
		? Omit<Entry, "when"> & { readonly when?: ActivityWhenDraft }
		: Entry;

type ActivityWhenDraft =
	| { readonly kind: "now" }
	| { readonly kind: "unknown" }
	| { readonly kind: "date"; readonly finishedDay: string; readonly startedDay?: string }
	| { readonly kind: "instant"; readonly finishedOn: string; readonly startedOn?: string };

export const EARLIER_PAGE_LIMIT = 100;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const WHOLE_NUMBER = /^\d+$/;
const DECIMAL_NUMBER = /^\d+(?:\.\d+)?$/;

const INTENT_ORDER: Record<MediaActivityLogger["family"], readonly ActivityIntent[]> = {
	show: ["episode", "progress", "status"],
	flat: ["finished", "progress", "status"],
	podcast: ["episode", "progress", "status"],
	positional: ["progress", "finished", "status"],
};

export const activityIntents = (text: MediaText, logger: MediaActivityLogger) =>
	INTENT_ORDER[logger.family].map((value) => {
		const label = text("log.intent", { intent: value });
		return { value, label, content: label };
	});

const dayParts = (day: string) => {
	const match = DAY.exec(day);
	if (match === null) {
		return undefined;
	}
	const [year, month, date] = match.slice(1).map(Number);
	if (year === undefined || month === undefined || date === undefined) {
		return undefined;
	}
	const noon = new Date(year, month - 1, date, 12);
	return localDay(noon.getTime()) === day ? noon : undefined;
};

const isActivityDay = (day: string) => dayParts(day) !== undefined;

/** What choosing `when` changes; Yesterday is a finish on the day before `today`. */
export const chosenWhen = (when: ActivityWhenKind, today: string): Partial<ActivityDraft> => {
	const day = when === "yesterday" ? dayParts(today) : undefined;
	if (day === undefined) {
		return { when };
	}
	day.setDate(day.getDate() - 1);
	return { when, time: null, startedDay: "", finishedDay: localDay(day.getTime()) };
};

const isDated = ({ when }: Pick<ActivityDraft, "when">) => when === "date" || when === "yesterday";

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
	logger: MediaActivityLogger,
): logger is Extract<MediaActivityLogger, { family: "show" | "podcast" }> =>
	logger.family === "show" || logger.family === "podcast";

/** The unit a title's own progress counts in, or an episode's for titles followed by episode. */
export const activityProgressUnit = (logger: MediaActivityLogger) => {
	if (isEpisodic(logger)) {
		return episodeProgressUnit;
	}
	return logger.family === "flat" ? logger.progressUnit : undefined;
};

/** What one episode's position is measured against, in place of its title's. */
export const episodeLogContext = (
	context: MediaActivityLogContext,
	episode: undefined | Pick<ActivityEpisode, "state" | "runtime" | "position" | "progressPercent">,
): MediaActivityLogContext =>
	episode === undefined
		? context
		: {
				...context,
				state: episode.state,
				runtime: episode.runtime,
				position: episode.position,
				positionTotal: episode.runtime,
				progressPercent: episode.progressPercent,
			};

export const activityUnitTotal = (
	logger: MediaActivityLogger,
	context: MediaActivityLogContext,
) => {
	const unit = activityProgressUnit(logger);
	return unit === undefined ? null : context[unit.field];
};

const unitAmount = (amount: string) => {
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
const draftAmount = (
	logger: MediaActivityLogger,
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
const amountFields = (
	logger: MediaActivityLogger,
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
const initialIntent = (logger: MediaActivityLogger, context: MediaActivityLogContext) =>
	logger.family === "flat" && context.state === "in_progress"
		? "progress"
		: (INTENT_ORDER[logger.family][0] ?? "finished");

export const initialActivityDraft = (
	logger: MediaActivityLogger,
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

export type ActivityDraftErrors = {
	readonly time?: string;
	readonly status?: string;
	readonly percent?: string;
	readonly position?: string;
	/** A required value is still blank, which needs no message. */
	readonly incomplete?: true;
	readonly when?: DisplayText;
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
	timeZone: string,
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

const timeError = (text: MediaText, time: ActivityTimeDraft, today: string, withStart: boolean) => {
	const finished = resolveActivityDateTime(time.finished, time.timeZone);
	if (finished.iso === null) {
		return finished.error;
	}
	if (time.finished.value.slice(0, 10) > today) {
		return text("log.error.future");
	}
	if (!withStart || time.started.value === "") {
		return undefined;
	}
	const started = resolveActivityDateTime(time.started, time.timeZone);
	if (started.iso === null) {
		return started.error;
	}
	return Date.parse(started.iso) > Date.parse(finished.iso)
		? text("log.error.start-after-finish")
		: undefined;
};

const whenError = (text: MediaText, draft: ActivityDraft, today: string) => {
	if (!isDated(draft)) {
		return undefined;
	}
	if (draft.time !== null) {
		return timeError(text, draft.time, today, draft.intent !== "episode");
	}
	if (!isActivityDay(draft.finishedDay)) {
		return draft.intent === "finished"
			? text("log.error.pick-finish-day")
			: text("log.error.pick-day");
	}
	if (draft.finishedDay > today) {
		return text("log.error.future");
	}
	if (draft.intent !== "episode" && draft.startedDay !== "") {
		if (!isActivityDay(draft.startedDay)) {
			return text("log.error.start-day-invalid");
		}
		if (draft.startedDay > draft.finishedDay) {
			return text("log.error.start-day-after-finish");
		}
	}
	return undefined;
};

/** Whether the finish is dated before activity that already reopened or advanced the run. */
export const asksWhetherRunEnds = (draft: ActivityDraft, context: MediaActivityLogContext) => {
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
		return draft.finishedDay < localDay(Date.parse(latest));
	}
	const { iso } = resolveActivityDateTime(draft.time.finished, draft.time.timeZone);
	return iso !== null && Date.parse(iso) < Date.parse(latest);
};

export const activityDraftErrors = (input: {
	readonly today: string;
	readonly text: MediaText;
	readonly draft: ActivityDraft;
	readonly logger: MediaActivityLogger;
	readonly context: MediaActivityLogContext;
}): ActivityDraftErrors => {
	const { text, draft, today, logger, context } = input;
	const errors: { -readonly [Key in keyof ActivityDraftErrors]: ActivityDraftErrors[Key] } = {};
	if (draft.intent === "status") {
		if (draft.status === context.state) {
			errors.status = text("log.error.same-status");
		}
		return errors;
	}
	{
		const when = whenError(text, draft, today);
		if (when !== undefined) {
			errors.when = when;
		}
	}
	if (activityDetailKeys(draft, context).includes("timeSpent") && parseDuration(draft) === null) {
		errors.time = text("log.error.duration");
	}
	if (draft.endsRun === undefined && asksWhetherRunEnds(draft, context)) {
		errors.incomplete = true;
	}
	if (draft.intent === "progress" && logger.family !== "positional") {
		const amount = draftAmount(logger, draft);
		const unit = activityProgressUnit(logger);
		if (draft.amount.trim() === "") {
			if (!draft.amountOptional) {
				errors.incomplete = true;
			}
		} else if (amount.position === undefined && amount.progressPercent === undefined) {
			errors.percent =
				draft.amountUnit === "unit" && unit !== undefined
					? text("log.error.amount", { field: unit.field })
					: text("log.error.percent-range");
		}
	}
	if (draft.intent === "progress" && logger.family === "positional") {
		const unit = positionLogUnit(logger, draft.positionUnit);
		const total = activityPositionTotal(context, unit);
		const { position } = draft;
		if (
			position === undefined ||
			position < 1 ||
			(total !== null && position > total) ||
			(unit === "episodes" && !Number.isInteger(position))
		) {
			errors.position =
				total === null
					? text("log.error.position", { unit })
					: text("log.error.position-range", { unit, total });
		}
	}
	if (
		draft.item !== undefined &&
		(Option.isNone(Schema.decodeOption(MediaPosition)(draft.item)) ||
			mediaPositionError(mediaItemUnits(context.schemaSlug), draft.item) !== undefined)
	) {
		errors.position = text("log.error.item-number");
	}
	return errors;
};

export const hasActivityErrors = (errors: ActivityDraftErrors) => Object.keys(errors).length > 0;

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

/** The details the draft records, leaving out empty ones and those its record does not declare. */
const draftDetails = (
	draft: ActivityDraft,
	keys: readonly MediaActivityDetailKey[],
): MediaActivityDetails => {
	const timeSpent = parseDuration(draft);
	const platform = draft.platform[0]?.trim() ?? "";
	return {
		...(keys.includes("consumedOn") && draft.consumedOn.length > 0
			? { consumedOn: draft.consumedOn }
			: {}),
		...(keys.includes("timeSpent") && timeSpent !== undefined && timeSpent !== null
			? { timeSpent }
			: {}),
		...(keys.includes("platform") && platform !== "" ? { platform } : {}),
		...(keys.includes("completionExtent") && draft.completionExtent !== undefined
			? { completionExtent: draft.completionExtent }
			: {}),
	};
};

const whenDraft = (draft: ActivityDraft): ActivityWhenDraft => {
	if (draft.when === "now" || draft.when === "unknown") {
		return { kind: draft.when };
	}
	if (draft.time !== null) {
		const { time } = draft;
		const started =
			draft.intent === "episode" || time.started.value === ""
				? null
				: resolveActivityDateTime(time.started, time.timeZone).iso;
		return {
			kind: "instant",
			finishedOn: resolveActivityDateTime(time.finished, time.timeZone).iso ?? "",
			...(started === null ? {} : { startedOn: started }),
		};
	}
	return {
		kind: "date",
		finishedDay: draft.finishedDay,
		...(draft.intent !== "episode" && draft.startedDay !== ""
			? { startedDay: draft.startedDay }
			: {}),
	};
};

export const activityEntryDraft = (input: {
	readonly entityId: string;
	/** Whether `episodeEntityIds` is one of several submissions for the same choice. */
	readonly partial?: boolean;
	readonly draft: ActivityDraft;
	readonly logger: MediaActivityLogger;
	/** The episode a position belongs to on a title followed by episode. */
	readonly episodeId?: string | undefined;
	readonly context: MediaActivityLogContext;
	readonly episodeEntityIds: readonly string[];
}): ActivityEntryDraft => {
	const { draft, entityId } = input;
	const recorded = draftDetails(draft, activityDetailKeys(draft, input.context));
	const details = Object.keys(recorded).length === 0 ? {} : { details: recorded };
	if (draft.intent === "status") {
		return { ...details, entityId, kind: "status", status: draft.status };
	}
	if (draft.intent === "episode") {
		return {
			kind: "episodes",
			...(recorded.consumedOn === undefined
				? {}
				: { details: { consumedOn: recorded.consumedOn } }),
			when: whenDraft(draft),
			parentEntityId: entityId,
			episodeEntityIds: input.episodeEntityIds,
			...(input.partial === true ? { partial: true } : {}),
		};
	}
	if (draft.intent === "progress") {
		return {
			...details,
			kind: "progress",
			when: whenDraft(draft),
			...(input.episodeId === undefined
				? { entityId }
				: { parentEntityId: entityId, entityId: input.episodeId }),
			...(input.logger.family === "positional" ? {} : draftAmount(input.logger, draft)),
			...(input.logger.family === "positional" && draft.position !== undefined
				? {
						position: {
							position: draft.position,
							unit: positionLogUnit(input.logger, draft.positionUnit),
						},
					}
				: {}),
		};
	}
	return {
		...details,
		entityId,
		kind: "complete",
		when: whenDraft(draft),
		...(draft.endsRun === true && asksWhetherRunEnds(draft, input.context)
			? { endsRun: true }
			: {}),
	};
};

const resolveActivityWhen = (when: ActivityWhenDraft, submittedAt: string): MediaActivityWhen => {
	if (when.kind === "instant") {
		const finishedOn = Math.min(Date.parse(when.finishedOn), Date.parse(submittedAt));
		const startedOn =
			when.startedOn === undefined ? undefined : Math.min(Date.parse(when.startedOn), finishedOn);
		return {
			kind: "date",
			finishedOn: new Date(finishedOn).toISOString(),
			...(startedOn === undefined ? {} : { startedOn: new Date(startedOn).toISOString() }),
		};
	}
	if (when.kind !== "date") {
		return { kind: when.kind };
	}
	const finished = Math.min(
		Date.parse(`${when.finishedDay}T00:00:00.000Z`),
		Date.parse(submittedAt),
	);
	const started =
		when.startedDay === undefined
			? undefined
			: Math.min(Date.parse(`${when.startedDay}T00:00:00.000Z`), finished);
	return {
		kind: "date",
		calendarDate: when.finishedDay,
		finishedOn: new Date(finished).toISOString(),
		...(started === undefined ? {} : { startedOn: new Date(started).toISOString() }),
	};
};

export const activityLogInput = (
	entry: ActivityEntryDraft,
	submission: { readonly submittedAt: string; readonly submissionId: string },
): MediaActivityLogInput => {
	if (entry.kind === "status") {
		return { ...submission, entry };
	}
	return {
		...submission,
		entry: {
			...entry,
			when: resolveActivityWhen(entry.when ?? { kind: "now" }, submission.submittedAt),
		},
	};
};

export const episodeCode = (
	text: MediaText,
	logger: Pick<MediaActivityLogger, "family">,
	episode: Pick<ActivityEpisode, "seasonNumber" | "episodeNumber">,
) =>
	logger.family === "show"
		? text("log.episode-code-seasonal", {
				episode: episode.episodeNumber,
				season: episode.seasonNumber ?? 0,
			})
		: text("log.episode-code", { episode: episode.episodeNumber });

export const episodeCodeMessage = (
	logger: Pick<MediaActivityLogger, "family">,
	episode: Pick<ActivityEpisode, "seasonNumber" | "episodeNumber">,
) =>
	logger.family === "show"
		? catalogMessage("log.episode-code-seasonal", {
				episode: episode.episodeNumber,
				season: episode.seasonNumber ?? 0,
			})
		: catalogMessage("log.episode-code", { episode: episode.episodeNumber });

export const seasonMessage = (seasonNumber: number) =>
	seasonNumber === 0
		? catalogMessage("log.season-specials")
		: catalogMessage("log.season", { season: seasonNumber });

export const seasonLabel = (text: MediaText, seasonNumber: number) =>
	seasonNumber === 0 ? text("log.season-specials") : text("log.season", { season: seasonNumber });

export const defaultSeasonNumber = (context: {
	readonly seasons: readonly { readonly seasonNumber: number }[];
	readonly nextUp: null | { readonly seasonNumber: null | number };
}) => {
	const seasons = context.seasons.map(({ seasonNumber }) => seasonNumber);
	const next = context.nextUp?.seasonNumber;
	if (next !== null && next !== undefined) {
		return next;
	}
	return seasons.find((number) => number > 0) ?? seasons[0];
};

export const selectedEpisode = (input: {
	readonly seasonNumber: null | number;
	readonly selectedId: string | undefined;
	readonly choices: readonly ActivityEpisode[];
	readonly initial: undefined | ActivityEpisode;
	readonly nextUp: null | Omit<ActivityEpisode, "state">;
}): undefined | ActivityEpisode => {
	const { nextUp, choices, initial } = input;
	const nextUpApplies = nextUp !== null && (nextUp.seasonNumber ?? null) === input.seasonNumber;
	const id = input.selectedId ?? (nextUpApplies ? nextUp.id : choices[0]?.id);
	const listed = choices.find((choice) => choice.id === id);
	if (listed !== undefined) {
		return listed;
	}
	if (initial?.id === id) {
		return initial;
	}
	if (nextUp === null || nextUp.id !== id) {
		return undefined;
	}
	return { ...nextUp, state: "untracked", seasonNumber: nextUp.seasonNumber ?? null };
};

export const episodeStateLabel = (input: {
	readonly text: MediaText;
	readonly logger: MediaActivityLogger;
	readonly nextUpId: string | undefined;
	readonly episode: Pick<ActivityEpisode, "id" | "state">;
}) => {
	if (input.episode.state === "complete") {
		return input.text("log.episode-state-done", { verb: input.logger.copy.verb });
	}
	if (input.episode.state === "in_progress") {
		return input.text("browse.status.in-progress");
	}
	return input.episode.id === input.nextUpId ? input.text("episodes.next-up") : undefined;
};

export const backfillSummary = (
	text: MediaText,
	formatters: Formatters,
	logger: MediaActivityLogger,
	earlier: readonly Pick<ActivityEpisode, "seasonNumber" | "episodeNumber">[],
) => {
	const codes = earlier.slice(0, 3).map((episode) => episodeCode(text, logger, episode));
	const listed =
		earlier.length > 3
			? [...codes, text("log.backfill-more", { count: earlier.length - 3 })]
			: codes;
	return {
		label: text("log.backfill-label", { count: earlier.length, verb: logger.copy.verb }),
		detail: text("log.backfill-detail", {
			codes: formatters.list({ type: "conjunction" }).format(listed),
		}),
	};
};

/** What saving an amount confirms, with a time split into hours and minutes. */
export const savedAmountMessage = (unit: "pages" | "minutes", position: number) =>
	unit === "minutes"
		? catalogMessage("log.success.time", {
				minutes: position % 60,
				hours: Math.floor(position / 60),
			})
		: catalogMessage("log.success.amount", { unit, position });

export const activityCopyLabels = (input: {
	readonly name: string;
	readonly text: MediaText;
	readonly episodeCount: number;
	readonly draft: ActivityDraft;
	readonly logger: MediaActivityLogger;
	readonly context: MediaActivityLogContext;
	readonly episodeCode: undefined | { readonly text: string; readonly message: LocalMessage };
}): { readonly submit: string; readonly offerReview: boolean; readonly success: LocalMessage } => {
	const { text, draft, logger } = input;
	const { verb } = logger.copy;
	if (draft.intent === "finished") {
		return {
			offerReview: true,
			submit: text("log.submit.finished", { verb }),
			success:
				draft.when === "unknown"
					? catalogMessage("log.success.finished-unknown", { verb, name: input.name })
					: catalogMessage("log.success.finished", { verb, name: input.name }),
		};
	}
	if (draft.intent === "progress" && logger.family === "positional") {
		return {
			offerReview: false,
			submit: text("log.submit.save-progress"),
			success: catalogMessage("log.success.position", {
				verb,
				position: draft.position ?? 0,
				unit: positionLogUnit(logger, draft.positionUnit),
			}),
		};
	}
	if (draft.intent === "progress") {
		const started = draft.amountOptional && draft.amount.trim() === "";
		const { position, progressPercent } = draftAmount(logger, draft);
		let success: LocalMessage;
		if (started) {
			success = catalogMessage("log.success.started", { verb });
		} else if (position !== undefined) {
			success = savedAmountMessage(position.unit, position.position);
		} else {
			success = catalogMessage("log.success.percent", { percent: (progressPercent ?? 0) / 100 });
		}
		return {
			success,
			offerReview: false,
			submit: started ? text("log.submit.start", { verb }) : text("log.submit.save-progress"),
		};
	}
	if (draft.intent === "episode") {
		const many = input.episodeCount > 1;
		return {
			offerReview: false,
			submit: many
				? text("log.submit.episodes", { verb, count: input.episodeCount })
				: text("log.submit.episode", {
						verb,
						code: input.episodeCode?.text ?? text("log.episode-fallback"),
					}),
			success: many
				? catalogMessage("log.success.episodes", { verb, count: input.episodeCount })
				: catalogMessage("log.success.episode", {
						verb,
						code: input.episodeCode?.message ?? catalogMessage("log.episode-fallback"),
					}),
		};
	}
	return {
		offerReview: false,
		submit: text("log.submit.status", { status: draft.status }),
		success: catalogMessage("log.success.status", { status: draft.status }),
	};
};

export const activityStatusOptions = (text: MediaText, logger: MediaActivityLogger) =>
	[
		{
			value: "backlog",
			label: text("log.status.label", { status: "backlog" }),
			detail: text("log.status.detail-backlog", { verb: logger.copy.verb }),
		},
		{
			value: "on_hold",
			detail: text("log.status.detail-on-hold"),
			label: text("log.status.label", { status: "on_hold" }),
		},
		{
			value: "dropped",
			label: text("log.status.label", { status: "dropped" }),
			detail: text("log.status.detail-dropped", { verb: logger.copy.verb }),
		},
	] as const satisfies readonly {
		readonly label: string;
		readonly detail: string;
		readonly value: MediaActivityStatus;
	}[];

export const activityStatusNote = (
	text: MediaText,
	logger: MediaActivityLogger,
	context: MediaActivityLogContext,
) => {
	if (logger.family === "show" || logger.family === "podcast") {
		return text("log.status.note-episodes");
	}
	if (context.position !== null) {
		return text("log.status.note-position", {
			unit: context.position.unit,
			position: context.position.position,
		});
	}
	const progress = context.progressPercent ?? 0;
	return progress > 0 ? text("log.status.note-progress", { percent: progress / 100 }) : undefined;
};

export const activityRuntimeHint = (
	text: MediaText,
	formatters: Formatters,
	runtime: null | number,
) =>
	runtime === null
		? undefined
		: text("log.runtime-hint", { runtime: formatDuration(formatters, runtime * 60, "minute") });

export type ActivityEditIntent = Extract<ActivityIntent, "episode" | "finished" | "progress">;

const numberProperty = (ref: MediaActivityEventRef, key: string) => {
	const value = ref.properties[key];
	return typeof value === "number" ? value : undefined;
};

const storedPosition = (ref: MediaActivityEventRef) =>
	Option.getOrUndefined(Schema.decodeUnknownOption(MediaPosition)(ref.properties["position"]));

export const parsePositionNumber = (unit: MediaItemUnit, text: string) =>
	(unit === "episodes" ? WHOLE_NUMBER : DECIMAL_NUMBER).test(text) ? Number(text) : undefined;

/** A text property as a list: a list's text elements, a text value alone, or nothing. */
const textListProperty = (ref: MediaActivityEventRef, key: string) => {
	const value = ref.properties[key];
	if (typeof value === "string") {
		return [value];
	}
	return Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];
};

const textProperty = (ref: MediaActivityEventRef, key: string) => {
	const value = ref.properties[key];
	return typeof value === "string" ? value : undefined;
};

const dayOf = (instant: string) => localDay(Date.parse(instant));

/** The Log activity draft that shows a stored completion or progress update as it is now. */
export const activityEditDraft = (input: {
	readonly today: string;
	readonly timeZone: string;
	readonly ref: MediaActivityEventRef;
	readonly intent: ActivityEditIntent;
	readonly logger: MediaActivityLogger;
	readonly context: MediaActivityLogContext;
}): ActivityDraft => {
	const { ref } = input;
	const base = initialActivityDraft(input.logger, input.context, input.today);
	const minutes = numberProperty(ref, "timeSpent");
	const percent = numberProperty(ref, "progressPercent");
	const startedOn = textProperty(ref, "startedOn");
	const calendarDate = textProperty(ref, "calendarDate");
	const stored = storedPosition(ref);
	const instant = (original: string): ActivityDateTimeDraft => ({
		original,
		value: toDateTimeInput(original, input.timeZone),
	});
	return {
		...base,
		...(input.intent === "finished" && stored !== undefined ? { item: stored } : {}),
		...(ref.entityId !== input.context.id &&
		(input.logger.family === "show" || input.logger.family === "podcast")
			? { episodeId: ref.entityId }
			: {}),
		intent: input.intent,
		position: stored?.position ?? base.position,
		positionUnit:
			input.logger.family === "positional" && input.intent === "progress" && stored !== undefined
				? positionLogUnit(input.logger, stored.unit)
				: base.positionUnit,
		...amountFields(input.logger, { position: stored, progressPercent: percent }),
		...durationDraft(minutes),
		amountOptional: true,
		platform: textListProperty(ref, "platform"),
		consumedOn: textListProperty(ref, "consumedOn"),
		finishedDay: calendarDate ?? dayOf(ref.occurredAt),
		startedDay: startedOn === undefined ? "" : dayOf(startedOn),
		when: ref.properties["dateUnknown"] === true ? "unknown" : "date",
		completionExtent: Option.getOrUndefined(
			Schema.decodeUnknownOption(MediaActivityDetails.fields.completionExtent)(
				ref.properties["completionExtent"],
			),
		),
		time:
			calendarDate === undefined && ref.properties["dateUnknown"] !== true
				? {
						timeZone: input.timeZone,
						finished: instant(ref.occurredAt),
						started: startedOn === undefined ? { value: "" } : instant(startedOn),
					}
				: null,
	};
};

const sameTime = (left: null | ActivityTimeDraft, right: null | ActivityTimeDraft) =>
	left === right ||
	(left !== null &&
		right !== null &&
		[left.started, left.finished].every((value, index) => {
			const other = index === 0 ? right.started : right.finished;
			return value.value === other.value && value.occurrence === other.occurrence;
		}));

const editWhen = (
	draft: ActivityDraft,
	initial: ActivityDraft,
	ref: MediaActivityEventRef,
	submittedAt: string,
): MediaActivityPatch["when"] => {
	const startedDay = draft.intent === "episode" ? "" : draft.startedDay;
	const unchanged =
		draft.when === initial.when &&
		(draft.when === "unknown" ||
			(sameTime(draft.time, initial.time) &&
				(draft.time !== null ||
					(draft.finishedDay === initial.finishedDay && startedDay === initial.startedDay))));
	if (unchanged) {
		return undefined;
	}
	if (draft.when === "unknown") {
		return { kind: "unknown" };
	}
	if (draft.time !== null) {
		const resolved = resolveActivityWhen(whenDraft(draft), submittedAt);
		return resolved.kind === "date" ? resolved : undefined;
	}
	const resolved = resolveActivityWhen(
		{ kind: "date", finishedDay: draft.finishedDay, ...(startedDay === "" ? {} : { startedDay }) },
		submittedAt,
	);
	if (resolved.kind !== "date") {
		return undefined;
	}
	const keepFinished =
		initial.when === "date" && initial.time === null && draft.finishedDay === initial.finishedDay;
	const finishedOn = keepFinished ? ref.occurredAt : resolved.finishedOn;
	const startedOn =
		startedDay !== "" && startedDay === initial.startedDay && initial.time === null
			? textProperty(ref, "startedOn")
			: resolved.startedOn;
	return {
		finishedOn,
		kind: "date",
		calendarDate: draft.finishedDay,
		...(startedOn === undefined
			? {}
			: { startedOn: Date.parse(startedOn) > Date.parse(finishedOn) ? finishedOn : startedOn }),
	};
};

const activityDetailsPatch = (
	draft: ActivityDraft,
	initial: ActivityDraft,
	context: MediaActivityLogContext,
): MediaActivityDetailsPatch => {
	const keys = activityDetailKeys(draft, context);
	return mediaActivityDetailsPatch(draftDetails(initial, keys), draftDetails(draft, keys));
};

/** The fields the edit changed, or `undefined` when nothing differs from the stored record. */
export const activityEditPatch = (input: {
	readonly submittedAt: string;
	readonly draft: ActivityDraft;
	readonly initial: ActivityDraft;
	readonly ref: MediaActivityEventRef;
	readonly logger: MediaActivityLogger;
	readonly context: MediaActivityLogContext;
}): undefined | MediaActivityPatch => {
	const { ref, draft, initial } = input;
	const patch: { -readonly [Key in keyof MediaActivityPatch]: MediaActivityPatch[Key] } = {};
	if (draft.item !== undefined && !sameMediaPosition(draft.item, initial.item)) {
		patch.position = draft.item;
	}
	if (draft.episodeId !== undefined && draft.episodeId !== initial.episodeId) {
		patch.episodeEntityId = draft.episodeId;
	}
	if (draft.intent === "progress") {
		if (input.logger.family === "positional" && ref.entityId === input.context.id) {
			const unit = positionLogUnit(input.logger, draft.positionUnit);
			const stored = storedPosition(ref);
			if (
				draft.position !== undefined &&
				(draft.position !== initial.position || draft.positionUnit !== initial.positionUnit)
			) {
				patch.position = {
					...(stored?.unit === unit && stored.position === draft.position ? stored : {}),
					unit,
					position: draft.position,
				};
			}
		} else if (draft.amount !== initial.amount || draft.amountUnit !== initial.amountUnit) {
			const amount = draftAmount(input.logger, draft);
			const stored = {
				position: storedPosition(ref),
				progressPercent: numberProperty(ref, "progressPercent"),
			};
			if (amount.position !== undefined) {
				if (!sameMediaPosition(amount.position, stored.position)) {
					patch.position = amount.position;
				}
			} else if (amount.progressPercent !== undefined) {
				if (amount.progressPercent !== stored.progressPercent) {
					patch.progressPercent = amount.progressPercent;
				}
			} else if (stored.position !== undefined) {
				patch.position = null;
			} else if (stored.progressPercent !== undefined) {
				patch.progressPercent = null;
			}
		}
	}
	{
		const when = editWhen(draft, initial, ref, input.submittedAt);
		if (when !== undefined) {
			patch.when = when;
		}
	}
	{
		const details = activityDetailsPatch(draft, initial, input.context);
		if (Object.keys(details).length > 0) {
			patch.details = details;
		}
	}
	return Object.keys(patch).length === 0 ? undefined : patch;
};

/** The stored record's fields as a precondition, with every editable key it lacks marked absent. */
export const eventPrecondition = (
	ref: MediaActivityEventRef,
	editableKeys: readonly string[],
): MediaEventSnapshot => ({
	entityId: ref.entityId,
	occurredAt: ref.occurredAt,
	properties: ref.properties,
	sessionEntityId: ref.sessionEntityId,
	absentProperties: editableKeys.filter((key) => !Object.hasOwn(ref.properties, key)),
});
