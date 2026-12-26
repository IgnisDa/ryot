import { LocaleTag } from "@ryot-io/i18n/locale";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";

import {
	AuthMiddleware,
	AuthRateLimited,
	DemoOperationProtected,
	UserInitializing,
	WriteAccessDenied,
} from "../../auth-middleware";
import { BadRequest, SubmissionExpired, ValidationFailed } from "../../errors";
import { MutationPolicy } from "../../http-annotations";
import {
	PluginCaptureId,
	PluginId,
	type PluginPackageId,
	PluginPackageSegment,
	pluginPackageSegments,
	UserId,
} from "../../schema/brands";
import { DownloadUrlResponse } from "../../schema/downloads";
import { EntitlementRequired } from "../../schema/entitlement";
import { JsonValue } from "../../schema/json";
import { ReadOnlyFrame } from "../pages/read-only-frame";
import {
	PluginCapture,
	PluginCaptureLayout,
	PluginDraftRevision,
	SavePluginCaptureBody,
} from "./drafts";
import {
	ApprovePluginActivationBody,
	InspectPluginBody,
	InstallPluginBody,
	PluginApprovalRequired,
	PluginConflictError,
	PluginFirstPartyAppRequired,
	PluginInspection,
	PluginInstallationWriteResult,
	PluginInstallResult,
	PluginInvocationError,
	PluginInvokeBody,
	PluginInvokeResult,
	PluginLocaleCatalogs,
	PluginNotFoundError,
	PluginOperationRejected,
	PluginPackageUpdateResult,
	PluginPendingActivationRevision,
	PluginPushResult,
	PluginRequestError,
	PluginRevisionClient,
	PushPluginBody,
	SetPluginDataAccessBody,
	SetPluginPublisherBody,
	UpdatePluginInstallationBody,
	UpdatePrivatePluginBody,
} from "./schemas";

export const PLUGIN_CATALOG_CONNECTED_EVENT = "connected";
export const PLUGIN_CATALOG_INVALIDATED_EVENT = "catalog-invalidated";
export const PluginCatalogEventStream = HttpApiSchema.StreamUint8Array({
	contentType: "text/event-stream",
});

const PluginCatalogConnectedMessage = Schema.Struct({ version: Schema.String });

export const decodePluginCatalogConnectedMessage = Schema.decodeUnknownResult(
	Schema.fromJsonString(PluginCatalogConnectedMessage),
	{ onExcessProperty: "error" },
);
export const encodePluginCatalogConnectedMessage = Schema.encodeResult(
	Schema.fromJsonString(PluginCatalogConnectedMessage),
);

const PluginCatalogInvalidatedMessage = Schema.Struct({ userId: UserId });
type PluginCatalogInvalidatedMessage = typeof PluginCatalogInvalidatedMessage.Type;

export const decodePluginCatalogInvalidatedMessage = Schema.decodeUnknownResult(
	Schema.fromJsonString(PluginCatalogInvalidatedMessage),
	{ onExcessProperty: "error" },
);
export const encodePluginCatalogInvalidatedMessage = Schema.encodeResult(
	Schema.fromJsonString(PluginCatalogInvalidatedMessage),
	{ onExcessProperty: "error" },
);

export const PluginsGroup = HttpApiGroup.make("plugins")
	.annotate(OpenApi.Description, "Manages installed plugins for this instance.")
	.add(
		HttpApiEndpoint.get("events", "/plugins/events", {
			success: PluginCatalogEventStream,
		}).annotate(
			OpenApi.Description,
			"Streams plugin catalog events for the caller, opening with the caller's catalog version.",
		),
	)
	.add(
		HttpApiEndpoint.get("messages", "/plugins/messages/:locale/:catalogVersion/:clientBuild", {
			success: PluginLocaleCatalogs,
			params: { locale: LocaleTag, clientBuild: Schema.String, catalogVersion: Schema.String },
		}).annotate(
			OpenApi.Description,
			"Returns the caller's listed plugins' message catalogs for one locale, without fallbacks. Responses are immutable while `catalogVersion` is the caller's current catalog version and are not stored otherwise; the server ignores `clientBuild`, which scopes cached responses to the build of the client that decodes them.",
		),
	)
	.add(
		HttpApiEndpoint.get(
			"revisionClient",
			"/plugins/revisions/:pluginId/:contentHash/:clientBuild",
			{
				success: PluginRevisionClient,
				error: [PluginNotFoundError.pipe(HttpApiSchema.status(404))],
				params: { pluginId: PluginId, contentHash: Schema.String, clientBuild: Schema.String },
			},
		).annotate(
			OpenApi.Description,
			"Returns the client catalog data of a visible plugin's revision. Responses are immutable for the content hash; the server ignores `clientBuild`, which scopes cached responses to the build of the client that decodes them.",
		),
	)
	.add(
		HttpApiEndpoint.post(
			"createExportTicket",
			"/plugins/revisions/:pluginId/:contentHash/export-url",
			{
				success: DownloadUrlResponse,
				params: { pluginId: PluginId, contentHash: Schema.String },
				error: [PluginNotFoundError.pipe(HttpApiSchema.status(404))],
			},
		)
			.annotate(MutationPolicy, "read")
			.annotate(
				OpenApi.Description,
				"Creates a short-lived URL to download the source archive of a stored revision of the caller's private plugin.",
			),
	)
	.add(
		HttpApiEndpoint.post("inspect", "/plugins/inspect", {
			success: PluginInspection,
			payload: InspectPluginBody,
			error: [
				PluginRequestError.pipe(HttpApiSchema.status(400)),
				PluginNotFoundError.pipe(HttpApiSchema.status(404)),
				PluginConflictError.pipe(HttpApiSchema.status(409)),
			],
		}).annotate(
			OpenApi.Description,
			"Validates an uploaded plugin archive as an install candidate, or as an update of the given private installation, and returns its manifest summary without installing it or consuming the upload.",
		),
	)
	.add(
		HttpApiEndpoint.post("install", "/plugins", {
			payload: InstallPluginBody,
			success: PluginInstallResult.pipe(HttpApiSchema.status(201)),
			error: [
				PluginRequestError.pipe(HttpApiSchema.status(400)),
				PluginApprovalRequired.pipe(HttpApiSchema.status(403)),
				PluginConflictError.pipe(HttpApiSchema.status(409)),
			],
		}).annotate(
			OpenApi.Description,
			"Builds an uploaded plugin source archive and installs it privately with initial configuration. A revision that can do more than its plugin's active one activates only with `approved` covering its review from a first-party app; any other caller leaves it pending approval in Ryot, which refuses configuration.",
		),
	)
	.add(
		HttpApiEndpoint.put("update", "/plugins/installations/:installationId/package", {
			payload: UpdatePrivatePluginBody,
			success: PluginPackageUpdateResult,
			params: { installationId: Schema.String },
			error: [
				PluginRequestError.pipe(HttpApiSchema.status(400)),
				PluginApprovalRequired.pipe(HttpApiSchema.status(403)),
				PluginNotFoundError.pipe(HttpApiSchema.status(404)),
				PluginConflictError.pipe(HttpApiSchema.status(409)),
			],
		}).annotate(
			OpenApi.Description,
			"Builds an uploaded plugin source archive and atomically updates the selected private plugin package. A supplied config replaces the stored one; omitted secrets keep their stored values. A revision that can do more than the active one activates only with `approved` covering its review from a first-party app; any other caller leaves it pending approval in Ryot, which refuses configuration.",
		),
	)
	.add(
		HttpApiEndpoint.post("push", "/plugins/push", {
			payload: PushPluginBody,
			success: PluginPushResult,
			error: [
				PluginRequestError.pipe(HttpApiSchema.status(400)),
				PluginNotFoundError.pipe(HttpApiSchema.status(404)),
				PluginConflictError.pipe(HttpApiSchema.status(409)),
			],
		}).annotate(
			OpenApi.Description,
			"Builds an uploaded plugin source archive and installs it privately, or updates the caller's private plugin with the same package ID. The package ID's publisher must be the caller's publisher (`publisher-mismatch` otherwise); a caller without one adopts it, unless it is reserved (`publisher-reserved`). A new installation starts with an empty config; an update keeps the stored one. A revision that can do more than the active one waits for approval in Ryot, and the plugin keeps running its active revision.",
		),
	)
	.add(
		HttpApiEndpoint.put("setPublisher", "/plugins/publisher", {
			payload: SetPluginPublisherBody,
			success: Schema.Void.pipe(HttpApiSchema.status(204)),
			error: [
				PluginRequestError.pipe(HttpApiSchema.status(400)),
				PluginFirstPartyAppRequired.pipe(HttpApiSchema.status(403)),
				PluginConflictError.pipe(HttpApiSchema.status(409)),
			],
		}).annotate(
			OpenApi.Description,
			"Sets the publisher of the caller's plugin package IDs from a first-party app, while the caller has no private plugins (`publisher-locked` otherwise). Publishers of the server's system plugins and Ryot's reserved publishers answer `publisher-reserved`.",
		),
	)
	.add(
		HttpApiEndpoint.post(
			"approveActivation",
			"/plugins/pending-activations/:pendingActivationId/approve",
			{
				payload: ApprovePluginActivationBody,
				success: PluginInstallationWriteResult,
				params: { pendingActivationId: Schema.String },
				error: [
					PluginRequestError.pipe(HttpApiSchema.status(400)),
					PluginApprovalRequired.pipe(HttpApiSchema.status(403)),
					PluginNotFoundError.pipe(HttpApiSchema.status(404)),
					PluginConflictError.pipe(HttpApiSchema.status(409)),
				],
			},
		).annotate(
			OpenApi.Description,
			"Activates the caller's pending plugin revision from a first-party app, installing a plugin that was only pending with an empty config. Answers `activation-review-stale` when the pending activation was replaced or the plugin's active revision changed since the given review revision.",
		),
	)
	.add(
		HttpApiEndpoint.delete(
			"declineActivation",
			"/plugins/pending-activations/:pendingActivationId/:reviewRevision",
			{
				success: Schema.Void.pipe(HttpApiSchema.status(204)),
				params: {
					pendingActivationId: Schema.String,
					reviewRevision: Schema.FiniteFromString.pipe(
						Schema.decodeTo(PluginPendingActivationRevision),
					),
				},
				error: [
					PluginApprovalRequired.pipe(HttpApiSchema.status(403)),
					PluginNotFoundError.pipe(HttpApiSchema.status(404)),
					PluginConflictError.pipe(HttpApiSchema.status(409)),
				],
			},
		).annotate(
			OpenApi.Description,
			"Discards the caller's pending plugin revision from a first-party app; the plugin keeps running its active revision, and a plugin that was only pending is removed. Answers `activation-review-stale` when the pending activation was replaced since the given review revision.",
		),
	)
	.add(
		HttpApiEndpoint.delete("discardWorkspace", "/plugins/drafts/:pluginId/:draftRevision", {
			success: Schema.Void.pipe(HttpApiSchema.status(204)),
			headers: { "idempotency-key": Schema.optional(Schema.NonEmptyString) },
			params: {
				pluginId: PluginId,
				draftRevision: Schema.FiniteFromString.pipe(Schema.decodeTo(PluginDraftRevision)),
			},
			error: [
				PluginRequestError.pipe(HttpApiSchema.status(400)),
				PluginFirstPartyAppRequired.pipe(HttpApiSchema.status(403)),
				PluginNotFoundError.pipe(HttpApiSchema.status(404)),
				PluginConflictError.pipe(HttpApiSchema.status(409)),
			],
		}).annotate(
			OpenApi.Description,
			"Discards the caller's draft of a private plugin that was never activated, from a first-party app, with the plugin and any activation pending for it. Answers `draft-revision-stale` when the draft changed since the given draft revision, and `plugin-activated` once the plugin has been activated. A retry with the same idempotency key succeeds after the draft is gone.",
		),
	)
	.add(
		HttpApiEndpoint.put("saveCapture", "/plugins/drafts/:pluginId/captures/:layout", {
			success: PluginCapture,
			payload: SavePluginCaptureBody,
			params: { pluginId: PluginId, layout: PluginCaptureLayout },
			error: [
				ValidationFailed.pipe(HttpApiSchema.status(400)),
				PluginFirstPartyAppRequired.pipe(HttpApiSchema.status(403)),
				PluginNotFoundError.pipe(HttpApiSchema.status(404)),
				PluginConflictError.pipe(HttpApiSchema.status(409)),
			],
		}).annotate(
			OpenApi.Description,
			"Replaces the caller's capture of a private plugin draft's preview in a layout with a JPEG, from a first-party app with Ryot Pro, and returns it under a new capture ID. Answers `draft-revision-stale` unless the revision and draft revision are the workspace's build.",
		),
	)
	.add(
		HttpApiEndpoint.get("capture", "/plugins/drafts/captures/:captureId", {
			params: { captureId: PluginCaptureId },
			success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array({ contentType: "image/jpeg" })),
			error: [
				PluginFirstPartyAppRequired.pipe(HttpApiSchema.status(403)),
				PluginNotFoundError.pipe(HttpApiSchema.status(404)),
			],
		}).annotate(
			OpenApi.Description,
			"Returns the JPEG of one of the caller's plugin draft captures, from a first-party app with Ryot Pro. A replaced capture answers `capture-not-found`.",
		),
	)
	.add(
		HttpApiEndpoint.delete("uninstall", "/plugins/installations/:installationId/:activationId", {
			success: PluginInstallationWriteResult,
			params: { activationId: Schema.String, installationId: Schema.String },
			error: [
				PluginConflictError.pipe(HttpApiSchema.status(409)),
				PluginNotFoundError.pipe(HttpApiSchema.status(404)),
			],
		}).annotate(
			OpenApi.Description,
			"Uninstalls the caller's private plugin unless a workflow or persistent resource still references it.",
		),
	)
	.add(
		HttpApiEndpoint.patch("updatePluginState", "/plugins/installations/:installationId/state", {
			payload: UpdatePluginInstallationBody,
			success: PluginInstallationWriteResult,
			params: { installationId: Schema.String },
			error: [
				PluginRequestError.pipe(HttpApiSchema.status(400)),
				PluginNotFoundError.pipe(HttpApiSchema.status(404)),
				PluginConflictError.pipe(HttpApiSchema.status(409)),
			],
		}).annotate(
			OpenApi.Description,
			"Update the caller's plugin installation. A supplied config replaces the stored one; omitted secrets keep their stored values.",
		),
	)
	.add(
		HttpApiEndpoint.put("setDataAccess", "/plugins/data-access", {
			payload: SetPluginDataAccessBody,
			success: Schema.Void.pipe(HttpApiSchema.status(204)),
		})
			.annotate(
				OpenApi.Description,
				"Sets whether the caller's plugins may use the account's data on every signed-in device. Installations whose plugin has since been uninstalled or reinstalled are left unchanged.",
			)
			.annotate(MutationPolicy, "demo-write"),
	)
	.add(
		HttpApiEndpoint.put(
			"saveUserSettings",
			"/plugins/installations/:installationId/user-settings",
			{
				params: { installationId: Schema.String },
				payload: Schema.Record(Schema.String, JsonValue),
				success: Schema.Void.pipe(HttpApiSchema.status(204)),
				error: [
					BadRequest.pipe(HttpApiSchema.status(400)),
					ValidationFailed.pipe(HttpApiSchema.status(400)),
					PluginRequestError.pipe(HttpApiSchema.status(400)),
					PluginNotFoundError.pipe(HttpApiSchema.status(404)),
				],
			},
		).annotate(OpenApi.Description, "Saves the caller's settings for a plugin installation."),
	)
	.add(
		HttpApiEndpoint.delete(
			"resetUserSettings",
			"/plugins/installations/:installationId/user-settings",
			{
				params: { installationId: Schema.String },
				success: Schema.Void.pipe(HttpApiSchema.status(204)),
				error: [
					BadRequest.pipe(HttpApiSchema.status(400)),
					ValidationFailed.pipe(HttpApiSchema.status(400)),
					PluginRequestError.pipe(HttpApiSchema.status(400)),
					PluginNotFoundError.pipe(HttpApiSchema.status(404)),
				],
			},
		).annotate(
			OpenApi.Description,
			"Resets the caller's settings for a plugin installation to defaults.",
		),
	)
	.middleware(AuthMiddleware)
	.add(
		// Operation manifests enforce their own demo access when invoked.
		HttpApiEndpoint.post("invoke", "/plugins/:publisher/:name/operations/:operationSlug", {
			payload: PluginInvokeBody,
			success: PluginInvokeResult,
			params: {
				name: PluginPackageSegment,
				operationSlug: Schema.String,
				publisher: PluginPackageSegment,
			},
			error: [
				AuthUnauthorized.pipe(HttpApiSchema.status(401)),
				DemoOperationProtected.pipe(HttpApiSchema.status(403)),
				EntitlementRequired.pipe(HttpApiSchema.status(402)),
				WriteAccessDenied.pipe(HttpApiSchema.status(403)),
				ReadOnlyFrame.pipe(HttpApiSchema.status(403)),
				PluginConflictError.pipe(HttpApiSchema.status(409)),
				PluginNotFoundError.pipe(HttpApiSchema.status(404)),
				PluginRequestError.pipe(HttpApiSchema.status(400)),
				SubmissionExpired.pipe(HttpApiSchema.status(410)),
				AuthRateLimited.pipe(HttpApiSchema.status(429)),
				UserInitializing.pipe(HttpApiSchema.status(503)),
				PluginOperationRejected.pipe(HttpApiSchema.status(422)),
				PluginInvocationError.pipe(HttpApiSchema.status(502)),
			],
		}).annotate(
			OpenApi.Description,
			"Invokes a named plugin operation as a synchronous sandbox execution, enforcing the operation's declared authentication mode. An optional idempotency key reuses the same execution for retries with immutable input.",
		),
	);

/** The file name an exported plugin source archive downloads as. */
export const pluginExportFileName = (packageId: PluginPackageId) => {
	const { name, publisher } = pluginPackageSegments(packageId);
	return `${publisher}-${name}.zip`;
};

export const PluginDownloadsGroup = HttpApiGroup.make("pluginDownloads")
	.annotate(OpenApi.Description, "Downloads plugin source archives with a short-lived URL")
	.add(
		HttpApiEndpoint.get("downloadExport", "/plugins/revisions/:pluginId/:contentHash/export", {
			query: { ticket: Schema.NonEmptyString },
			success: HttpApiSchema.StreamUint8Array(),
			params: { pluginId: PluginId, contentHash: Schema.String },
			error: [PluginNotFoundError.pipe(HttpApiSchema.status(404))],
		}).annotate(
			OpenApi.Description,
			"Downloads the source archive of a private plugin revision with a short-lived URL",
		),
	);
