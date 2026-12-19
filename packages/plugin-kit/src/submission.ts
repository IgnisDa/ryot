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
