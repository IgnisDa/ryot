import { Message } from "@ryot-app/i18n/message";
import { Schema } from "effect";

import { EntitySchemaSlug, EventSchemaSlug, ImportRunId } from "../../schema/brands";
import { EntitlementRequiredReason } from "../../schema/entitlement";
import { JsonValue } from "../../schema/json";
import { DeclarationReference } from "../plugins/references";
import { PluginInstallationUnavailableReason } from "../scripts/boundary-reason";
import { importRunFailureStages } from "./types";

export const ingestionBlockReasonFields = {
	key: Schema.NonEmptyString,
	code: Schema.Literals(["configuration-required", "connection-required", "oauth-client-required"]),
};

export const ImportRunStatus = Schema.Literals([
	"pending",
	"blocked",
	"expired",
	"running",
	"cancelling",
	"completed",
	"failed",
	"cancelled",
]);
export type ImportRunStatus = typeof ImportRunStatus.Type;

export const terminalImportRunStatuses = [
	"completed",
	"failed",
	"cancelled",
	"expired",
] as const satisfies ReadonlyArray<ImportRunStatus>;
const terminalImportRunStatusSet: ReadonlySet<ImportRunStatus> = new Set(terminalImportRunStatuses);
export const isTerminalImportRunStatus = (status: ImportRunStatus) =>
	terminalImportRunStatusSet.has(status);

export const ImportRequestFailureReason = Schema.Union([
	Schema.Struct({ source: Schema.String, code: Schema.Literal("source-not-found") }),
	Schema.Struct({ source: Schema.String, code: Schema.Literal("workflow-unavailable") }),
	Schema.Struct({ field: Schema.NullOr(Schema.String), code: Schema.Literal("invalid-input") }),
	Schema.Struct({ field: Schema.String, code: Schema.Literal("upload-unavailable") }),
	Schema.Struct({ operation: Schema.String, code: Schema.Literal("queue-unavailable") }),
	Schema.Struct({
		allowedExtensions: Schema.Array(Schema.String),
		code: Schema.Literal("unsupported-file-extension"),
	}),
	Schema.Struct({
		source: Schema.String,
		code: Schema.Literal("source-not-ready"),
		blockReasons: Schema.Array(Schema.Struct(ingestionBlockReasonFields)),
	}),
]);

export type ImportRequestFailureReason = typeof ImportRequestFailureReason.Type;

export class ImportRequestError extends Schema.TaggedError<
	ImportRequestError,
	{ readonly brand: unique symbol }
>()("ImportRequestError", { reason: ImportRequestFailureReason }) {}

export class ImportNotFoundError extends Schema.TaggedError<
	ImportNotFoundError,
	{ readonly brand: unique symbol }
>()("ImportNotFoundError", {
	reason: Schema.Struct({ runId: ImportRunId, code: Schema.Literal("run-not-found") }),
}) {}

const ImportConflictReason = Schema.Union([
	Schema.Struct({ runId: ImportRunId, code: Schema.Literal("submission-key-conflict") }),
	Schema.Struct({
		runId: ImportRunId,
		status: ImportRunStatus,
		code: Schema.Literal("run-not-cancellable"),
	}),
	Schema.Struct({
		runId: ImportRunId,
		status: ImportRunStatus,
		code: Schema.Literal("run-not-terminal"),
	}),
]);
type ImportConflictReason = typeof ImportConflictReason.Type;

export class ImportConflictError extends Schema.TaggedError<
	ImportConflictError,
	{ readonly brand: unique symbol }
>()("ImportConflictError", { reason: ImportConflictReason }) {}

export const ImportRunFailureReason = Schema.Union([
	PluginInstallationUnavailableReason,
	Schema.Struct({ code: Schema.Literal("captured-input-unavailable") }),
	Schema.Struct({ code: Schema.Literal("captured-input-corrupt") }),
	EntitlementRequiredReason,
	Schema.Struct({ code: Schema.Literal("source-fetch-failed") }),
	Schema.Struct({ code: Schema.Literal("event-policy-failed") }),
	Schema.Struct({ code: Schema.Literal("integration-disabled") }),
	Schema.Struct({ code: Schema.Literal("integrations-disabled") }),
	Schema.Struct({ code: Schema.Literal("integration-not-found") }),
	Schema.Struct({ code: Schema.Literal("database-commit-failed") }),
	Schema.Struct({ code: Schema.Literal("provider-details-failed") }),
	Schema.Struct({ code: Schema.Literal("provider-resolution-failed") }),
	Schema.Struct({
		detail: Schema.optionalKey(Message),
		code: Schema.Literal("input-transformation-failed"),
	}),
	Schema.Struct({ operation: Schema.String, code: Schema.Literal("queue-unavailable") }),
	Schema.Struct({ operation: Schema.String, code: Schema.Literal("unexpected-failure") }),
]);

export type ImportRunFailureReason = typeof ImportRunFailureReason.Type;

const ImportRunFailureSchema = Schema.Struct({
	id: Schema.String,
	runId: ImportRunId,
	createdAt: Schema.String,
	itemIndex: Schema.Finite,
	reason: ImportRunFailureReason,
	sourceLabel: Schema.NullOr(Schema.String),
	sourceIdentifier: Schema.NullOr(Schema.String),
	eventSchemaSlug: Schema.NullOr(EventSchemaSlug),
	entitySchemaSlug: Schema.NullOr(EntitySchemaSlug),
	stage: Schema.Literals([...importRunFailureStages]),
});

const ImportRunFailuresExport = Schema.Struct({
	runId: ImportRunId,
	source: Schema.String,
	failures: Schema.Array(ImportRunFailureSchema),
});

type ImportRunFailuresExport = typeof ImportRunFailuresExport.Type;

export const importInternalPropertyNames: ReadonlySet<string> = new Set([
	"integrationId",
	"integrationContext",
	"integrationScriptSlug",
]);

export const isImportUploadTokenField = (field: string) =>
	field === "uploadToken" || field.endsWith("UploadToken");

const InputSummary = Schema.Record(Schema.String, Schema.Unknown);

export const ListedImportRun = Schema.Struct({
	id: ImportRunId,
	source: Schema.String,
	status: ImportRunStatus,
	createdAt: Schema.String,
	updatedAt: Schema.String,
	inputSummary: InputSummary,
	startedAt: Schema.NullOr(Schema.String),
	finishedAt: Schema.NullOr(Schema.String),
	failureReason: Schema.NullOr(ImportRunFailureReason),
});

export type ListedImportRun = typeof ListedImportRun.Type;

export const CreateImportRunBody = Schema.StructWithRest(
	Schema.Struct({ source: DeclarationReference }),
	[Schema.Record(Schema.String, JsonValue)],
).pipe(Schema.annotate({ identifier: "CreateImportRunBody" }));

export type CreateImportRunBody = typeof CreateImportRunBody.Type;
