import { OperationFollowUpAction } from "@ryot-io/contract/modules/plugins/follow-ups";
import { EventId } from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { Schema } from "effect";

export const NonBlankString = Schema.String.pipe(
	Schema.check(
		Schema.makeFilter((value) => value.trim().length > 0 || "Expected a nonblank value"),
	),
);

export const IsoTimestamp = Schema.String.pipe(
	Schema.check(
		Schema.makeFilter(
			(value) => Number.isFinite(Date.parse(value)) || "Expected a valid timestamp",
		),
	),
);

export const SubmissionEnvelope = Schema.Struct({
	submittedAt: IsoTimestamp,
	submissionId: NonBlankString.pipe(Schema.check(Schema.isMaxLength(96))),
});

/** What the client sends the operation named by `followUps`, with every event created so far. */
export const FollowUpInput = Schema.Struct({
	...SubmissionEnvelope.fields,
	context: JsonValue,
	eventIds: Schema.Array(EventId),
	action: OperationFollowUpAction,
});
