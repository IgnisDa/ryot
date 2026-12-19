import { Schema } from "@ryot-io/plugin-kit/effect";
import {
	CalendarDate,
	EntityId,
	IsoTimestamp,
	NonBlankString,
	SubmissionEnvelope,
} from "@ryot-io/plugin-kit/schema";

import { MediaActivityDetails, MediaActivityDetailsPatch } from "./activity-details";
import { MediaPosition } from "./consumption";

export const mediaActivityStatuses = ["backlog", "on_hold", "dropped"] as const;

export const MAX_ACTIVITY_EPISODES = 500;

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
		startedOn: Schema.optional(IsoTimestamp),
		calendarDate: Schema.optional(CalendarDate),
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
		details: Schema.optionalKey(MediaActivityDetails),
	}),
	Schema.Struct({
		entityId: NonBlankString,
		kind: Schema.Literal("progress"),
		when: Schema.optional(MediaActivityWhen),
		position: Schema.optional(MediaPosition),
		details: Schema.optionalKey(MediaActivityDetails),
		progressPercent: Schema.optional(ProgressPercent),
		progressPages: Schema.optional(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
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
		parentEntityId: NonBlankString,
		kind: Schema.Literal("episodes"),
		details: Schema.optionalKey(MediaEpisodeBatchDetails),
		episodeEntityIds: Schema.Array(NonBlankString).pipe(
			Schema.check(Schema.isMinLength(1)),
			Schema.check(Schema.isMaxLength(MAX_ACTIVITY_EPISODES)),
			Schema.check(Schema.isUnique()),
		),
	}),
]);

export type MediaActivityEntry = typeof MediaActivityEntry.Type;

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

export const MediaActivityLogOutput = Schema.Struct({ count: Schema.Int });

export type MediaActivityLogOutput = typeof MediaActivityLogOutput.Type;

export const MediaActivityEditOutput = Schema.Struct({ count: Schema.Int });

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
	position: Schema.optional(MediaPosition),
	when: Schema.optional(MediaActivityEditWhen),
	episodeEntityId: Schema.optional(NonBlankString),
	details: Schema.optional(MediaActivityDetailsPatch),
	progressPercent: Schema.optional(Schema.NullOr(ProgressPercent)),
	progressPages: Schema.optional(
		Schema.NullOr(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
	),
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
