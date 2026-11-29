import { Message } from "@ryot-app/i18n/message";
import { Schema } from "effect";

import { ImportRunId, IntegrationId, UserId } from "../../schema/brands";
import { JsonValue } from "../../schema/json";
import { strictStruct } from "../../schema/utils";
import { ImportRunFailureReason, ImportRunStatus, ingestionBlockReasonFields } from "./schemas";

const Count = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)));

export const INGESTION_CAPTURE_MAX_BYTES = 4 * 1024 * 1024;

export const IngestionScope = Schema.Struct({ userId: UserId, runId: ImportRunId });
export type IngestionScope = typeof IngestionScope.Type;

export const IngestionCodeReason = Schema.Struct({
	code: Schema.NonEmptyString,
	key: Schema.NullOr(Schema.String),
});
export type IngestionCodeReason = typeof IngestionCodeReason.Type;

/** A policy skipped the record; `message` is the policy owner's stamped explanation. */
export const IngestionPolicyReason = strictStruct({
	message: Message,
	code: Schema.Literal("policy-rejected"),
});
export type IngestionPolicyReason = typeof IngestionPolicyReason.Type;

export const IngestionReason = Schema.Union([
	IngestionPolicyReason,
	Schema.Struct({ ...IngestionCodeReason.fields, detail: Schema.optionalKey(Message) }),
]);
export type IngestionReason = typeof IngestionReason.Type;

export const IngestionBlockReason = Schema.Struct(ingestionBlockReasonFields);
export type IngestionBlockReason = typeof IngestionBlockReason.Type;

export const IngestionPlan = Schema.Struct({
	operation: Schema.NonEmptyString,
	selection: Schema.Record(Schema.String, JsonValue),
});
export type IngestionPlan = typeof IngestionPlan.Type;

export const IngestionPins = Schema.Struct({
	scriptId: Schema.NonEmptyString,
	executionId: Schema.NonEmptyString,
	pluginRevisionId: Schema.NullOr(Schema.String),
	pluginConfigRevisionId: Schema.NullOr(Schema.String),
});
export type IngestionPins = typeof IngestionPins.Type;

export const IngestionOutcomeCounts = Schema.Struct({
	created: Count,
	updated: Count,
	skipped: Count,
	unchanged: Count,
	unsuccessful: Count,
});
export type IngestionOutcomeCounts = typeof IngestionOutcomeCounts.Type;

export const IngestionSummary = Schema.Array(
	Schema.Struct({
		counts: IngestionOutcomeCounts,
		unit: Schema.NonEmptyString.pipe(Schema.check(Schema.isMaxLength(128))),
		recordKind: Schema.NonEmptyString.pipe(Schema.check(Schema.isMaxLength(128))),
	}),
).pipe(Schema.check(Schema.isMaxLength(100)));
export type IngestionSummary = typeof IngestionSummary.Type;

export const IngestionActivity = Schema.Struct({
	completed: Count,
	id: Schema.NonEmptyString,
	unit: Schema.NonEmptyString,
	lastAdvancedAt: Schema.String,
	exactTotal: Schema.NullOr(Count),
	batchId: Schema.NullOr(Schema.String),
	parentId: Schema.NullOr(Schema.String),
	wait: Schema.NullOr(IngestionCodeReason),
	kind: Schema.Literals(["reading", "preparing", "resolving", "writing", "finishing"]),
	state: Schema.Literals(["pending", "running", "waiting", "completed", "failed", "cancelled"]),
});
export type IngestionActivity = typeof IngestionActivity.Type;

export const IngestionPayload = Schema.Struct({
	byteSize: Count,
	locator: Schema.NonEmptyString,
	checksum: Schema.NonEmptyString,
});
export type IngestionPayload = typeof IngestionPayload.Type;

export const IngestionCapture = Schema.Struct({
	ordinal: Count,
	checkpoint: JsonValue,
	id: Schema.NonEmptyString,
	payload: Schema.NullOr(IngestionPayload),
	phase: Schema.Literals(["collection", "application"]),
	state: Schema.Literals(["captured", "sealed", "released"]),
});
export type IngestionCapture = typeof IngestionCapture.Type;

export const IngestionBatch = Schema.Struct({
	ordinal: Count,
	id: Schema.NonEmptyString,
	summary: IngestionSummary,
	captureId: Schema.NonEmptyString,
	inputFingerprint: Schema.NonEmptyString,
	state: Schema.Literals(["pending", "applying", "applied"]),
});
export type IngestionBatch = typeof IngestionBatch.Type;

export const IngestionAttribution = Schema.Struct({
	recordId: Schema.NonEmptyString,
	sourceLabel: Schema.NullOr(Schema.String),
	sourceIdentifier: Schema.NullOr(Schema.String),
});
export type IngestionAttribution = typeof IngestionAttribution.Type;

export const IngestionOutcome = Schema.Struct({
	attribution: IngestionAttribution,
	operationId: Schema.NonEmptyString,
	reason: Schema.NullOr(IngestionReason),
	inputFingerprint: Schema.NonEmptyString,
	unit: Schema.NonEmptyString.pipe(Schema.check(Schema.isMaxLength(128))),
	recordKind: Schema.NonEmptyString.pipe(Schema.check(Schema.isMaxLength(128))),
	result: Schema.Literals(["created", "updated", "unchanged", "skipped", "unsuccessful"]),
});
export type IngestionOutcome = typeof IngestionOutcome.Type;

export const IngestionIssue = Schema.Struct({
	reason: IngestionReason,
	id: Schema.NonEmptyString,
	recordKind: Schema.NonEmptyString,
	operationId: Schema.NullOr(Schema.String),
	severity: Schema.Literals(["warning", "error"]),
	attribution: Schema.NullOr(IngestionAttribution),
});
export type IngestionIssue = typeof IngestionIssue.Type;

export const IngestionRun = Schema.Struct({
	userId: UserId,
	id: ImportRunId,
	source: Schema.String,
	status: ImportRunStatus,
	acceptedAt: Schema.String,
	summary: IngestionSummary,
	collectionSealed: Schema.Boolean,
	plan: Schema.NullOr(IngestionPlan),
	pins: Schema.NullOr(IngestionPins),
	startedAt: Schema.NullOr(Schema.String),
	finishedAt: Schema.NullOr(Schema.String),
	integrationId: Schema.NullOr(IntegrationId),
	blockDeadline: Schema.NullOr(Schema.String),
	activities: Schema.Array(IngestionActivity),
	blockReasons: Schema.Array(IngestionBlockReason),
	pluginInstallationId: Schema.NullOr(Schema.String),
	failureReason: Schema.NullOr(ImportRunFailureReason),
	executionKind: Schema.Literals(["source", "integration"]),
	expiryReason: Schema.NullOr(Schema.Literal("setup-deadline-expired")),
});
export type IngestionRun = typeof IngestionRun.Type;
