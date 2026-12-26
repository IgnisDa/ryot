import { Option, Schema } from "@ryot-io/plugin-kit/effect";
import type { DisplayText } from "@ryot-io/plugin-kit/messages";
import { CalendarDate, type TimeZone } from "@ryot-io/plugin-kit/schema";
import { parseDuration } from "@ryot-io/plugin-ui-sdk";

import type { MediaActivityLogContext } from "../../../shared/activity-log-recipes";
import { MediaPosition, mediaPositionError } from "../../../shared/consumption";
import { type MediaActivityProfile, mediaItemUnits } from "../../../shared/media-activity-profiles";
import type { MediaText } from "../../messages";
import {
	activityDetailKeys,
	type ActivityDraft,
	activityPositionTotal,
	activityProgressUnit,
	type ActivityTimeDraft,
	asksWhetherRunEnds,
	draftAmount,
	isDated,
	positionLogUnit,
	resolveActivityDateTime,
} from "./draft";

const isActivityDay = Schema.is(CalendarDate);

export type ActivityDraftErrors = {
	readonly time?: string;
	readonly status?: string;
	readonly percent?: string;
	readonly position?: string;
	/** A required value is still blank, which needs no message. */
	readonly incomplete?: true;
	readonly when?: DisplayText;
};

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

type DraftCheck = {
	readonly today: string;
	readonly text: MediaText;
	readonly draft: ActivityDraft;
	readonly logger: MediaActivityProfile;
	readonly context: MediaActivityLogContext;
};

export const activityDraftErrors = (input: DraftCheck): ActivityDraftErrors => {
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

/** The draft's errors, with the question only new activity has to answer. */
export const activityLogErrors = (
	input: DraftCheck & { readonly timeZone: TimeZone },
): ActivityDraftErrors => ({
	...activityDraftErrors(input),
	...(input.draft.endsRun === undefined &&
	asksWhetherRunEnds(input.draft, input.context, input.timeZone)
		? { incomplete: true }
		: {}),
});

export const hasActivityErrors = (errors: ActivityDraftErrors) => Object.keys(errors).length > 0;
