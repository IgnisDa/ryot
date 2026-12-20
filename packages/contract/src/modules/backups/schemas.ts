import { Schema } from "effect";

import { BackupRunId, PluginPackageId } from "../../schema/brands";

export const BackupRunStatus = Schema.Literals(["pending", "running", "completed", "failed"]);
export type BackupRunStatus = typeof BackupRunStatus.Type;

export const BackupRunKind = Schema.Literals(["export", "restore"]);
export type BackupRunKind = typeof BackupRunKind.Type;

export const BackupAccountDataCategory = Schema.Literals([
	"reminders",
	"events",
	"entities",
	"preferences",
	"relationships",
	"plugin-state",
	"integrations",
	"managed-assets",
	"notification-channels",
	"notification-subscriptions",
	"calendar-source-overrides",
]);
export type BackupAccountDataCategory = typeof BackupAccountDataCategory.Type;

export const BackupRunFailure = Schema.Union([
	Schema.Struct({ category: BackupAccountDataCategory, code: Schema.Literal("account-not-clean") }),
	Schema.Struct({
		code: Schema.Literal("archive-invalid"),
		path: Schema.optionalKey(Schema.String),
		maxBytes: Schema.optionalKey(Schema.Finite),
		maxCount: Schema.optionalKey(Schema.Finite),
		actualBytes: Schema.optionalKey(Schema.Finite),
		actualCount: Schema.optionalKey(Schema.Finite),
		issue: Schema.Literals([
			"invalid-entry",
			"invalid-path",
			"missing-entry",
			"count-mismatch",
			"duplicate-path",
			"entry-too-large",
			"invalid-archive",
			"unexpected-path",
			"truncated-ndjson",
			"undeclared-asset",
			"checksum-mismatch",
			"duplicate-record-id",
			"total-size-exceeded",
			"entry-count-exceeded",
			"missing-reference-mapping",
		]),
	}),
	Schema.Struct({
		code: Schema.Literal("archive-unsupported"),
		feature: Schema.Literals(["format", "compression"]),
	}),
	Schema.Struct({
		packageId: PluginPackageId,
		requiredVersion: Schema.String,
		code: Schema.Literal("required-plugin-unavailable"),
	}),
	Schema.Struct({ packageId: PluginPackageId, code: Schema.Literal("plugin-unreadable") }),
	Schema.Struct({ release: Schema.String, code: Schema.Literal("ryot-upgrade-required") }),
	Schema.Struct({ code: Schema.Literal("upload-unavailable") }),
	Schema.Struct({ code: Schema.Literal("history-changes-pending") }),
	Schema.Struct({ operation: BackupRunKind, code: Schema.Literal("unexpected-failure") }),
]);
export type BackupRunFailure = typeof BackupRunFailure.Type;

const BackupBadRequestReason = Schema.Union([
	Schema.Struct({ code: Schema.Literal("asset-forbidden") }),
	Schema.Struct({ code: Schema.Literal("account-not-found") }),
	Schema.Struct({ code: Schema.Literal("restore-has-no-artifact") }),
	Schema.Struct({ code: Schema.Literal("export-has-no-artifact") }),
]);

const BackupConflictReason = Schema.Union([
	Schema.Struct({ code: Schema.Literal("active-run-exists") }),
	Schema.Struct({ category: BackupAccountDataCategory, code: Schema.Literal("account-not-clean") }),
	Schema.Struct({ code: Schema.Literal("export-still-running") }),
	Schema.Struct({ code: Schema.Literal("run-still-active") }),
]);

const BackupNotFoundReason = Schema.Union([
	Schema.Struct({ code: Schema.Literal("run-not-found") }),
	Schema.Struct({ code: Schema.Literal("artifact-expired") }),
	Schema.Struct({ code: Schema.Literal("artifact-not-found") }),
]);

const BackupInternalErrorReason = Schema.Union([
	Schema.Struct({ code: Schema.Literal("persistence-failed") }),
	Schema.Struct({ code: Schema.Literal("export-dispatch-failed") }),
	Schema.Struct({ code: Schema.Literal("restore-dispatch-failed") }),
	Schema.Struct({ code: Schema.Literal("artifact-storage-unavailable") }),
	Schema.Struct({ code: Schema.Literal("artifact-delete-failed") }),
	Schema.Struct({ code: Schema.Literal("unexpected-error") }),
]);

export class BackupConflict extends Schema.TaggedError<
	BackupConflict,
	{ readonly brand: unique symbol }
>()("BackupConflict", { reason: BackupConflictReason }) {}

export class BackupNotFound extends Schema.TaggedError<
	BackupNotFound,
	{ readonly brand: unique symbol }
>()("BackupNotFound", { reason: BackupNotFoundReason }) {}

export class BackupBadRequest extends Schema.TaggedError<
	BackupBadRequest,
	{ readonly brand: unique symbol }
>()("BackupBadRequest", { reason: BackupBadRequestReason }) {}

export class BackupInternalError extends Schema.TaggedError<
	BackupInternalError,
	{ readonly brand: unique symbol }
>()("BackupInternalError", { reason: BackupInternalErrorReason }) {}

export const BackupRunArtifactProvider = Schema.Literals(["local", "s3"]);
export type BackupRunArtifactProvider = typeof BackupRunArtifactProvider.Type;

export const BackupRunIdResponse = Schema.Struct({ id: BackupRunId });
export type BackupRunIdResponse = typeof BackupRunIdResponse.Type;

export const CreateRestoreBody = Schema.Struct({ uploadToken: Schema.NonEmptyString });
export type CreateRestoreBody = typeof CreateRestoreBody.Type;
