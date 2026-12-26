import { Schema } from "@ryot-io/plugin-kit/effect";
import {
	CalendarDate,
	EntityId,
	EventId,
	FollowUpInput,
	IsoTimestamp,
	NonBlankString,
	OperationFollowUpResult,
	OperationFollowUps,
	SubmissionEnvelope,
} from "@ryot-io/plugin-kit/schema";

import { MediaActivityDetails, MediaActivityDetailsPatch } from "./activity-details";
import { MediaPosition } from "./consumption";

export const mediaActivityStatuses = ["backlog", "on_hold", "dropped"] as const;

/** Under the 500 events one change set may write, so the title's backlog entries can move with them. */
export const MAX_ACTIVITY_EPISODES = 490;

export const MEDIA_ACTIVITY_FOLLOW_UP_SLUG = "media-activity-follow-up";

const MAX_ACTIVITY_DELETE_EVENTS = 500;

const ProgressPercent = Schema.Finite.pipe(
	Schema.check(Schema.isGreaterThan(0)),
	Schema.check(Schema.isLessThanOrEqualTo(100)),
);

export const MediaActivityWhen = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("now") }),
	Schema.Struct({ kind: Schema.Literal("unknown") }),
	Schema.Struct({
		finishedOn: IsoTimestamp,
		kind: Schema.Literal("date"),
		startedOn: Schema.optionalKey(IsoTimestamp),
		calendarDate: Schema.optionalKey(CalendarDate),
	}),
]);

export type MediaActivityWhen = typeof MediaActivityWhen.Type;

export const MediaEpisodeBatchDetails = Schema.Struct({
	consumedOn: MediaActivityDetails.fields.consumedOn,
});

export const MediaActivityEntry = Schema.Union([
	Schema.Struct({
		when: MediaActivityWhen,
		entityId: NonBlankString,
		kind: Schema.Literal("complete"),
		/** Finishes the run in progress even when its last progress is dated later. */
		endsRun: Schema.optionalKey(Schema.Literal(true)),
		details: Schema.optionalKey(MediaActivityDetails),
	}),
	Schema.Struct({
		entityId: NonBlankString,
		kind: Schema.Literal("progress"),
		when: Schema.optional(MediaActivityWhen),
		position: Schema.optional(MediaPosition),
		details: Schema.optionalKey(MediaActivityDetails),
		progressPercent: Schema.optional(ProgressPercent),
		/** The show or podcast when `entityId` is one of its episodes. */
		parentEntityId: Schema.optionalKey(NonBlankString),
	}).pipe(
		Schema.check(
			Schema.makeFilter(
				({ position, progressPercent }) =>
					position === undefined ||
					progressPercent === undefined ||
					"Progress is either a position or a percent",
			),
		),
	),
	Schema.Struct({
		entityId: NonBlankString,
		kind: Schema.Literal("status"),
		status: Schema.Literals(mediaActivityStatuses),
		details: Schema.optionalKey(MediaActivityDetails),
	}),
	Schema.Struct({
		when: MediaActivityWhen,
		seasonEntityId: NonBlankString,
		parentEntityId: NonBlankString,
		kind: Schema.Literal("season"),
	}),
	Schema.Struct({
		when: MediaActivityWhen,
		parentEntityId: NonBlankString,
		kind: Schema.Literal("episodes"),
		partial: Schema.optionalKey(Schema.Literal(true)),
		details: Schema.optionalKey(MediaEpisodeBatchDetails),
		episodeEntityIds: Schema.Array(NonBlankString).pipe(
			Schema.check(Schema.isMinLength(1)),
			Schema.check(Schema.isMaxLength(MAX_ACTIVITY_EPISODES)),
			Schema.check(Schema.isUnique()),
		),
	}),
]);

export type MediaActivityEntry = typeof MediaActivityEntry.Type;

/** When a completion happened, as the instant and properties its event stores. */
export const completionProperties = (
	when: MediaActivityWhen,
	submittedAt: string,
	details: MediaActivityDetails,
) => ({
	occurredAt: when.kind === "date" ? when.finishedOn : submittedAt,
	properties: {
		...details,
		...(when.kind === "date" && when.startedOn !== undefined ? { startedOn: when.startedOn } : {}),
		...(when.kind === "unknown" ? { dateUnknown: true } : {}),
		...(when.kind === "date" && when.calendarDate !== undefined
			? { calendarDate: when.calendarDate }
			: {}),
	},
});

const whenIsOrdered = (when: MediaActivityWhen | MediaActivityEditWhen, submittedAt: number) => {
	if (when.kind !== "date") {
		return true;
	}
	const finishedOn = Date.parse(when.finishedOn);
	return (
		finishedOn <= submittedAt &&
		(when.startedOn === undefined || Date.parse(when.startedOn) <= finishedOn)
	);
};

export const MediaActivityLogInput = Schema.Struct({
	...SubmissionEnvelope.fields,
	entry: MediaActivityEntry,
}).pipe(
	Schema.check(
		Schema.makeFilter(({ entry, submittedAt }) =>
			"when" in entry && entry.when !== undefined
				? whenIsOrdered(entry.when, Date.parse(submittedAt)) ||
					"Dates must satisfy started on <= finished on <= now"
				: true,
		),
	),
);

export type MediaActivityLogInput = typeof MediaActivityLogInput.Type;

export const MediaActivityLogOutput = Schema.Struct({
	count: Schema.Int,
	followUps: Schema.optionalKey(OperationFollowUps),
});

export type MediaActivityLogOutput = typeof MediaActivityLogOutput.Type;

export const MediaActivityEditOutput = MediaActivityLogOutput;

const MediaActivityEditWhen = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("unknown") }),
	Schema.Struct({
		finishedOn: IsoTimestamp,
		kind: Schema.Literal("date"),
		startedOn: Schema.optional(IsoTimestamp),
		calendarDate: Schema.optional(CalendarDate),
	}),
]);

type MediaActivityEditWhen = typeof MediaActivityEditWhen.Type;

export const MediaEventSnapshot = Schema.Struct({
	entityId: EntityId,
	occurredAt: IsoTimestamp,
	sessionEntityId: Schema.NullOr(EntityId),
	properties: Schema.Record(Schema.String, Schema.Json),
	absentProperties: Schema.Array(Schema.String).pipe(
		Schema.check(Schema.isMaxLength(100)),
		Schema.check(Schema.isUnique()),
	),
});

export type MediaEventSnapshot = typeof MediaEventSnapshot.Type;

export const MediaActivityPatch = Schema.Struct({
	when: Schema.optional(MediaActivityEditWhen),
	episodeEntityId: Schema.optional(NonBlankString),
	details: Schema.optional(MediaActivityDetailsPatch),
	position: Schema.optional(Schema.NullOr(MediaPosition)),
	progressPercent: Schema.optional(Schema.NullOr(ProgressPercent)),
}).pipe(
	Schema.check(
		Schema.makeFilter((patch) => Object.keys(patch).length > 0 || "Expected at least one change"),
	),
	Schema.check(
		Schema.makeFilter(
			({ position, progressPercent }) =>
				position === undefined ||
				progressPercent === undefined ||
				"Progress is either a position or a percent",
		),
	),
);

export type MediaActivityPatch = typeof MediaActivityPatch.Type;

export const MediaActivityUpdateInput = Schema.Struct({
	...SubmissionEnvelope.fields,
	eventId: NonBlankString,
	patch: MediaActivityPatch,
	expected: MediaEventSnapshot,
}).pipe(
	Schema.check(
		Schema.makeFilter(({ patch, submittedAt }) =>
			patch.when === undefined
				? true
				: whenIsOrdered(patch.when, Date.parse(submittedAt)) ||
					"Dates must satisfy started on <= finished on <= now",
		),
	),
);

export type MediaActivityUpdateInput = typeof MediaActivityUpdateInput.Type;

export const MediaActivityDeleteInput = Schema.Struct({
	...SubmissionEnvelope.fields,
	/** Also deletes the ratings and reviews that name a deleted record. */
	withReviews: Schema.optional(Schema.Boolean),
	expected: Schema.optional(MediaEventSnapshot),
	eventIds: Schema.Array(NonBlankString).pipe(
		Schema.check(Schema.isMinLength(1)),
		Schema.check(Schema.isMaxLength(MAX_ACTIVITY_DELETE_EVENTS)),
		Schema.check(Schema.isUnique()),
	),
}).pipe(
	Schema.check(
		Schema.makeFilter(
			({ eventIds, expected }) =>
				expected === undefined ||
				eventIds.length === 1 ||
				"A precondition applies only to a single deleted record",
		),
	),
);

export type MediaActivityDeleteInput = typeof MediaActivityDeleteInput.Type;

/** An activity a log or a new date moved, as it was before. */
const MovedActivity = Schema.Union([
	Schema.Struct({ id: EventId, occurredAt: IsoTimestamp, kind: Schema.Literal("backlog") }),
	Schema.Struct({
		id: EventId,
		occurredAt: IsoTimestamp,
		kind: Schema.Literal("progress"),
		calendarDate: Schema.NullOr(CalendarDate),
	}),
]);

export type MovedActivity = typeof MovedActivity.Type;

/** Enough to restore, extend, date or rate what one submission saved. */
const MediaActivityFollowUpContext = Schema.Union([
	Schema.Struct({
		kind: Schema.Literal("logged"),
		rateEntityId: Schema.optionalKey(EntityId),
		/** Progress and backlog entries dated after this activity that were moved to it. */
		moved: Schema.optionalKey(Schema.Array(MovedActivity)),
		earlier: Schema.optionalKey(
			Schema.Struct({
				when: MediaActivityWhen,
				parentEntityId: EntityId,
				episodeEntityId: EntityId,
				kind: Schema.Literals(["show", "podcast"]),
				details: Schema.optionalKey(MediaEpisodeBatchDetails),
			}),
		),
	}),
	Schema.Struct({
		kind: Schema.Literal("deleted"),
		events: Schema.Array(
			Schema.Struct({
				entityId: EntityId,
				occurredAt: IsoTimestamp,
				eventSchemaSlug: NonBlankString,
				properties: Schema.Record(Schema.String, Schema.Json),
			}),
		),
	}),
]);

export type MediaActivityFollowUpContext = typeof MediaActivityFollowUpContext.Type;

export const MediaActivityFollowUpInput = Schema.Struct({
	...FollowUpInput.fields,
	context: MediaActivityFollowUpContext,
});

export const MediaActivityFollowUpOutput = Schema.Struct({
	count: Schema.Int,
	...OperationFollowUpResult.fields,
});

export type MediaActivityFollowUpInput = typeof MediaActivityFollowUpInput.Type;
