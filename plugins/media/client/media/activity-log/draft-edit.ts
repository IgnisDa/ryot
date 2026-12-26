import { Option, Schema } from "@ryot-io/plugin-kit/effect";
import { localDateOf, type TimeZone } from "@ryot-io/plugin-kit/schema";
import { durationDraft } from "@ryot-io/plugin-ui-sdk";
import { toDateTimeInput } from "@ryot-io/plugin-ui-sdk/datetime";

import {
	MediaActivityDetails,
	type MediaActivityDetailsPatch,
	mediaActivityDetailsPatch,
} from "../../../shared/activity-details";
import type { MediaActivityLogContext } from "../../../shared/activity-log-recipes";
import { MediaPosition, sameMediaPosition } from "../../../shared/consumption";
import type {
	MediaActivityPatch,
	MediaEventSnapshot,
} from "../../../shared/media-activity-operations";
import type { MediaActivityProfile } from "../../../shared/media-activity-profiles";
import type { MediaActivityEventRef } from "../activity-timeline";
import {
	type ActivityDateTimeDraft,
	activityDetailKeys,
	type ActivityDraft,
	type ActivityIntent,
	type ActivityTimeDraft,
	amountFields,
	draftAmount,
	initialActivityDraft,
	positionLogUnit,
} from "./draft";
import { draftDetails, draftWhen, untilSubmitted } from "./draft-entry";

export type ActivityEditIntent = Extract<ActivityIntent, "episode" | "finished" | "progress">;

const numberProperty = (ref: MediaActivityEventRef, key: string) => {
	const value = ref.properties[key];
	return typeof value === "number" ? value : undefined;
};

const storedPosition = (ref: MediaActivityEventRef) =>
	Option.getOrUndefined(Schema.decodeUnknownOption(MediaPosition)(ref.properties["position"]));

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

/** The Log activity draft that shows a stored completion or progress update as it is now. */
export const activityEditDraft = (input: {
	readonly today: string;
	readonly timeZone: TimeZone;
	readonly ref: MediaActivityEventRef;
	readonly intent: ActivityEditIntent;
	readonly logger: MediaActivityProfile;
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
		when: ref.properties["dateUnknown"] === true ? "unknown" : "date",
		finishedDay: calendarDate ?? localDateOf(ref.occurredAt, input.timeZone),
		startedDay: startedOn === undefined ? "" : localDateOf(startedOn, input.timeZone),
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
	const when = draftWhen(draft);
	return when.kind === "now" ? undefined : untilSubmitted(when, submittedAt);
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
	readonly logger: MediaActivityProfile;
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
		const when = editWhen(draft, initial, input.submittedAt);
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
