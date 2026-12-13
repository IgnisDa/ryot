import { CompiledCatalog, NamespaceCatalog } from "@ryot-io/i18n/catalog";
import { exceedsJsonBytes, jsonByteLength } from "@ryot-io/ts-utils/json";
import { Schema } from "effect";

import { contractErrorFields } from "../../errors";
import {
	PluginCaptureId,
	PluginId,
	PluginPackageId,
	PluginPackageSegment,
} from "../../schema/brands";
import { JsonValue } from "../../schema/json";
import { IsoUtcString, strictStruct } from "../../schema/utils";
import { CommitConflictCode, CommittedChanges } from "../changes/change-set";
import { SandboxExecutionError } from "../scripts/schemas";
import {
	PLUGIN_ACTIVATION_REVIEW_LIMITS,
	PluginAuthorityChange,
	PluginDataImpact,
} from "./authority";
import {
	PluginAssistantStarters,
	PluginClientEntities,
	PluginConfigSchema,
	PluginMetadata,
} from "./manifest";
import { SavedViewReference } from "./references";

const PLUGIN_DIAGNOSTIC_LIMITS = { count: 100, bytes: 256 * 1024 } as const;

const diagnosticPosition = Schema.optional(Schema.Int.check(Schema.isGreaterThan(0)));

export const PluginDiagnostic = Schema.Struct({
	code: Schema.String,
	message: Schema.String,
	line: diagnosticPosition,
	column: diagnosticPosition,
	file: Schema.optional(Schema.String),
	severity: Schema.Literals(["error", "warning", "info"]),
	phase: Schema.Literals(["source", "messages", "compile", "declare", "validate", "lint"]),
});

export type PluginDiagnostic = Schema.Schema.Type<typeof PluginDiagnostic>;

const PluginDiagnostics = Schema.Array(PluginDiagnostic).check(
	Schema.isMaxLength(PLUGIN_DIAGNOSTIC_LIMITS.count),
	Schema.makeFilter(
		(diagnostics) =>
			!exceedsJsonBytes(diagnostics, PLUGIN_DIAGNOSTIC_LIMITS.bytes) ||
			`Expected diagnostics of at most ${PLUGIN_DIAGNOSTIC_LIMITS.bytes} bytes as JSON`,
	),
);

export const limitPluginDiagnostics = (diagnostics: readonly PluginDiagnostic[]) => {
	const bounded: PluginDiagnostic[] = [];
	let bytes = 2;
	for (const diagnostic of diagnostics.slice(0, PLUGIN_DIAGNOSTIC_LIMITS.count)) {
		const next =
			bytes +
			(bounded.length === 0 ? 0 : 1) +
			(jsonByteLength(diagnostic) ?? Number.POSITIVE_INFINITY);
		if (next > PLUGIN_DIAGNOSTIC_LIMITS.bytes) {
			break;
		}
		bounded.push(diagnostic);
		bytes = next;
	}
	return bounded;
};

const PluginRuntimeDiagnostic = Schema.Struct({
	code: Schema.String,
	severity: Schema.Literal("error"),
	line: SandboxExecutionError.fields.line,
	phase: SandboxExecutionError.fields.phase,
	column: SandboxExecutionError.fields.column,
	message: SandboxExecutionError.fields.message,
});

const PluginSchemaEvolutionIssue = Schema.Struct({
	path: Schema.String,
	code: Schema.Literals([
		"enum-narrowed",
		"schema-changed",
		"schema-removed",
		"property-changed",
		"property-removed",
		"property-type-changed",
		"required-property-added",
	]),
});

const PluginPackageArchiveIssue = Schema.Literals([
	"malformed-zip",
	"path-non-utf8",
	"encrypted-entry",
	"directory-entry",
	"duplicate-entry",
	"manifest-invalid",
	"unexpected-entry",
	"missing-manifest",
	"path-noncanonical",
	"duplicate-manifest",
	"path-bytes-exceeded",
	"entry-count-exceeded",
	"unsupported-compression",
	"manifest-bytes-exceeded",
	"compressed-bytes-exceeded",
	"total-uncompressed-bytes-exceeded",
	"compiled-client-bytes-exceeded",
	"compiled-client-file-count-exceeded",
	"compiled-client-invalid",
	"compiled-client-metadata-bytes-exceeded",
	"compiled-script-bytes-exceeded",
	"compiled-script-invalid",
	"compiled-script-metadata-bytes-exceeded",
	"messages-bytes-exceeded",
	"messages-count-exceeded",
	"messages-invalid",
	"source-invalid",
	"source-bytes-exceeded",
]);

const PluginRequestFailureReason = Schema.Union([
	Schema.Struct({ code: Schema.Literal("asset-forbidden") }),
	Schema.Struct({ code: Schema.Literal("upload-unavailable") }),
	Schema.Struct({ packageId: PluginPackageId, code: Schema.Literal("reserved-system-identity") }),
	Schema.Struct({ code: Schema.Literal("publisher-reserved") }),
	Schema.Struct({ reference: SavedViewReference, code: Schema.Literal("home-view-hidden") }),
	Schema.Struct({ reference: SavedViewReference, code: Schema.Literal("home-view-not-found") }),
	Schema.Struct({
		pluginId: PluginId,
		packageId: PluginPackageId,
		expectedPackageId: PluginPackageId,
		code: Schema.Literal("package-id-mismatch"),
	}),
	Schema.Struct({
		issue: PluginPackageArchiveIssue,
		code: Schema.Literal("package-archive-invalid"),
	}),
	Schema.Struct({ code: Schema.Literal("rebuild-required") }),
	Schema.Struct({ code: Schema.Literal("data-impact-too-large") }),
	Schema.Struct({ code: Schema.Literal("data-used-by-other-plugins") }),
	Schema.Struct({ code: Schema.Literal("recorded-history-at-risk") }),
	Schema.Struct({ code: Schema.Literal("activation-review-too-large") }),
	Schema.Struct({ release: Schema.String, code: Schema.Literal("ryot-upgrade-required") }),
	Schema.Struct({ code: Schema.Literal("build-unavailable") }),
	Schema.Struct({ diagnostics: PluginDiagnostics, code: Schema.Literal("build-failed") }),
	Schema.Struct({ diagnostics: PluginDiagnostics, code: Schema.Literal("validation-failed") }),
	Schema.Struct({
		surfaces: Schema.Array(Schema.String),
		code: Schema.Literal("unsupported-manifest-surface"),
	}),
	Schema.Struct({
		code: Schema.Literal("schema-evolution-failed"),
		issues: Schema.Array(PluginSchemaEvolutionIssue),
	}),
	Schema.Struct({
		packageId: PluginPackageId,
		operationSlug: Schema.String,
		code: Schema.Literal("invalid-operation-scope"),
	}),
	Schema.Struct({
		reference: SavedViewReference,
		code: Schema.Literal("home-view-renderer-unavailable"),
	}),
]);

const PluginConflictReason = Schema.Union([
	Schema.Struct({ pluginId: PluginId, code: Schema.Literal("system-plugin") }),
	Schema.Struct({ packageId: PluginPackageId, code: Schema.Literal("already-installed") }),
	Schema.Struct({ pluginId: PluginId, code: Schema.Literal("entity-referenced") }),
	Schema.Struct({ pluginId: PluginId, code: Schema.Literal("workflow-referenced") }),
	Schema.Struct({ pluginId: PluginId, code: Schema.Literal("source-revision-stale") }),
	Schema.Struct({
		pluginId: PluginId,
		draftRevision: Schema.Int,
		code: Schema.Literal("draft-revision-stale"),
	}),
	Schema.Struct({ pluginId: PluginId, code: Schema.Literal("plugin-activated") }),
	Schema.Struct({ code: Schema.Literal("activation-review-stale") }),
	Schema.Struct({ code: Schema.Literal("publisher-locked") }),
	Schema.Struct({ publisher: PluginPackageSegment, code: Schema.Literal("publisher-mismatch") }),
	Schema.Struct({ conflict: CommitConflictCode, code: Schema.Literal("changes-conflict") }),
	Schema.Struct({ pluginId: PluginId, code: Schema.Literal("saved-view-referenced") }),
	Schema.Struct({ pluginId: PluginId, code: Schema.Literal("integration-referenced") }),
	Schema.Struct({
		pluginId: PluginId,
		packageId: PluginPackageId,
		code: Schema.Literal("package-identity-conflict"),
	}),
	Schema.Struct({
		pluginId: PluginId,
		declarations: Schema.Array(Schema.String),
		code: Schema.Literal("referenced-definition-incompatible"),
	}),
	Schema.Struct({
		pluginId: PluginId,
		diagnostics: PluginDiagnostics,
		code: Schema.Literal("definition-referenced"),
	}),
	Schema.Struct({
		pluginId: PluginId,
		code: Schema.Literal("installation-not-ready"),
		health: Schema.Literals(["failed", "installing", "incompatible", "needs-configuration"]),
	}),
]);

const PluginNotFoundReason = Schema.Union([
	Schema.Struct({ pluginId: PluginId, code: Schema.Literal("plugin-not-found") }),
	Schema.Struct({ installationId: Schema.String, code: Schema.Literal("installation-not-found") }),
	Schema.Struct({
		packageId: PluginPackageId,
		operationSlug: Schema.String,
		code: Schema.Literal("operation-not-found"),
	}),
	Schema.Struct({
		packageId: PluginPackageId,
		operationSlug: Schema.String,
		code: Schema.Literal("operation-scope-not-found"),
	}),
	Schema.Struct({ code: Schema.Literal("pending-activation-not-found") }),
	Schema.Struct({ captureId: PluginCaptureId, code: Schema.Literal("capture-not-found") }),
]);

const PluginInvocationFailureReason = Schema.Union([
	Schema.Struct({
		code: Schema.Literal("runtime-failed"),
		diagnostics: Schema.Array(PluginRuntimeDiagnostic),
	}),
]);

export class PluginOperationRejected extends Schema.TaggedError<
	PluginOperationRejected,
	{ readonly brand: unique symbol }
>()("PluginOperationRejected", contractErrorFields) {}

export class PluginConflictError extends Schema.TaggedError<
	PluginConflictError,
	{ readonly brand: unique symbol }
>()("PluginConflictError", { reason: PluginConflictReason }) {}

export class PluginNotFoundError extends Schema.TaggedError<
	PluginNotFoundError,
	{ readonly brand: unique symbol }
>()("PluginNotFoundError", { reason: PluginNotFoundReason }) {}

export class PluginRequestError extends Schema.TaggedError<
	PluginRequestError,
	{ readonly brand: unique symbol }
>()("PluginRequestError", { reason: PluginRequestFailureReason }) {}

export class PluginInvocationError extends Schema.TaggedError<
	PluginInvocationError,
	{ readonly brand: unique symbol }
>()("PluginInvocationError", { reason: PluginInvocationFailureReason }) {}

/** Activating the plugin's new authority needs a person's approval in Ryot, which this caller can't give. */
export class PluginApprovalRequired extends Schema.TaggedError<
	PluginApprovalRequired,
	{ readonly brand: unique symbol }
>()("PluginApprovalRequired", {
	reason: Schema.Struct({ code: Schema.Literal("approval-in-ryot-required") }),
}) {}

/** Only Ryot's own apps can make this change. */
export class PluginFirstPartyAppRequired extends Schema.TaggedError<
	PluginFirstPartyAppRequired,
	{ readonly brand: unique symbol }
>()("PluginFirstPartyAppRequired", {
	reason: Schema.Struct({ code: Schema.Literal("first-party-app-required") }),
}) {}

export const InspectPluginBody = strictStruct({
	uploadToken: Schema.String,
	installationId: Schema.optional(Schema.String),
});

export type InspectPluginBody = typeof InspectPluginBody.Type;

/** An archive's catalogs by locale, limited to the keys its manifest text names. */
export const PluginMessageCatalogs = Schema.Record(Schema.String, CompiledCatalog);
export type PluginMessageCatalogs = typeof PluginMessageCatalogs.Type;

/** One locale's catalogs of the caller's listed plugins, each under its plugin namespace. */
export const PluginLocaleCatalogs = strictStruct({
	catalogs: Schema.Array(strictStruct(NamespaceCatalog.fields)),
});
export type PluginLocaleCatalogs = typeof PluginLocaleCatalogs.Type;

/** A revision's client catalog data, immutable for its content hash. */
export const PluginRevisionClient = strictStruct({
	hasRootRoute: Schema.Boolean,
	clientEntities: Schema.NullOr(PluginClientEntities),
	assistantStarters: Schema.NullOr(PluginAssistantStarters),
});
export type PluginRevisionClient = typeof PluginRevisionClient.Type;

/**
 * What activating a candidate revision would change, and the catalogs that render its text. Impact
 * text naming a removed type or property resolves in `baseCatalogs`, the active revision's catalogs;
 * all other text resolves in `catalogs`, the candidate's. `activeVersion`, the version of the revision
 * it is reviewed against, is present only when the candidate updates one. `untried`, present only for
 * a draft build, counts the operations and queries it adds or changes that no dry run tried.
 */
export const PluginActivationReview = Schema.Struct({
	metadata: PluginMetadata,
	catalogs: PluginMessageCatalogs,
	baseCatalogs: PluginMessageCatalogs,
	activeVersion: Schema.optionalKey(Schema.String),
	untried: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
	impact: Schema.Array(PluginDataImpact).check(
		Schema.isMaxLength(PLUGIN_ACTIVATION_REVIEW_LIMITS.impact),
	),
	changes: Schema.Array(PluginAuthorityChange).check(
		Schema.isMaxLength(PLUGIN_ACTIVATION_REVIEW_LIMITS.changes),
	),
});

export type PluginActivationReview = typeof PluginActivationReview.Type;

/** The changes and data impact of the review a person approved, echoed back unchanged. */
export const PluginActivationApproval = strictStruct({
	impact: PluginActivationReview.fields.impact,
	changes: PluginActivationReview.fields.changes,
});

export type PluginActivationApproval = typeof PluginActivationApproval.Type;

export const InstallPluginBody = Schema.Struct({
	uploadToken: Schema.String,
	config: Schema.Record(Schema.String, JsonValue),
	approved: Schema.optional(PluginActivationApproval),
});

export type InstallPluginBody = Schema.Schema.Type<typeof InstallPluginBody>;

export const PluginInspection = Schema.Struct({
	review: PluginActivationReview,
	configSchema: PluginConfigSchema,
});

export type PluginInspection = typeof PluginInspection.Type;

export const UpdatePrivatePluginBody = strictStruct({
	contentHash: Schema.String,
	uploadToken: Schema.String,
	approved: Schema.optional(PluginActivationApproval),
	config: Schema.optional(Schema.Record(Schema.String, JsonValue)),
});

export type UpdatePrivatePluginBody = typeof UpdatePrivatePluginBody.Type;

export const UpdatePluginInstallationBody = strictStruct({
	isHidden: Schema.optional(Schema.Boolean),
	config: Schema.optional(Schema.Record(Schema.String, JsonValue)),
	sortOrder: Schema.optional(
		Schema.Int.pipe(
			Schema.check(Schema.isBetween({ maximum: 2_147_483_647, minimum: -2_147_483_648 })),
		),
	),
});

export type UpdatePluginInstallationBody = typeof UpdatePluginInstallationBody.Type;

export const PluginHomeViewSelection = strictStruct({
	savedView: Schema.NullOr(SavedViewReference),
});

export type PluginHomeViewSelection = typeof PluginHomeViewSelection.Type;

export const PluginInstallationHealth = Schema.Literals([
	"ready",
	"failed",
	"installing",
	"incompatible",
	"needs-configuration",
]);

export const PluginInstallationIncompatibilityReason = Schema.Literals([
	"rebuild-required",
	"ryot-upgrade-required",
	"package-identity-conflict",
]);
export type PluginInstallationIncompatibilityReason =
	typeof PluginInstallationIncompatibilityReason.Type;

export const PluginInstallationWriteResult = Schema.Struct({
	id: Schema.String,
	pluginId: PluginId,
});

/** A candidate revision that waits for approval in Ryot; the plugin keeps running its active one. */
const PluginPendingActivationResult = Schema.Struct({
	pluginId: PluginId,
	status: Schema.Literal("pending"),
});

export const PluginInstallResult = Schema.Union([
	Schema.Struct({
		...PluginInstallationWriteResult.fields,
		activationId: Schema.String,
		status: Schema.Literal("active"),
	}),
	PluginPendingActivationResult,
]);

export const PluginPackageUpdateResult = Schema.Union([
	Schema.Struct({ ...PluginInstallationWriteResult.fields, status: Schema.Literal("active") }),
	PluginPendingActivationResult,
]);

/** The review revision of the pending activation a person approved or declined. */
export const PluginPendingActivationRevision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const ApprovePluginActivationBody = strictStruct({
	reviewRevision: PluginPendingActivationRevision,
});

export const PushPluginBody = strictStruct({ uploadToken: Schema.String });

export const SetPluginPublisherBody = strictStruct({ publisher: PluginPackageSegment });

export type PushPluginBody = typeof PushPluginBody.Type;

/** The pushed revision's content hash, with the installation that runs it once it is active. */
export const PluginPushResult = Schema.Union([
	Schema.Struct({
		...PluginInstallationWriteResult.fields,
		contentHash: Schema.String,
		status: Schema.Literal("active"),
	}),
	Schema.Struct({ ...PluginPendingActivationResult.fields, contentHash: Schema.String }),
]);

export const PluginInvokeBody = Schema.Struct({
	payload: JsonValue,
	submittedAt: Schema.optional(IsoUtcString),
	contentHash: Schema.optional(Schema.String),
	idempotencyKey: Schema.optional(Schema.NonEmptyString),
}).pipe(
	Schema.check(
		Schema.makeFilter(
			(body) =>
				(body.idempotencyKey === undefined) === (body.submittedAt === undefined) ||
				"An idempotency key and its submission time must be sent together",
		),
	),
);

export type PluginInvokeBody = Schema.Schema.Type<typeof PluginInvokeBody>;

export const PluginInvokeResult = Schema.Struct({ result: JsonValue, committed: CommittedChanges });

export type PluginInvokeResult = Schema.Schema.Type<typeof PluginInvokeResult>;
