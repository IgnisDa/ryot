import {
	ManagedAssetLocator,
	ManagedAssetResolutionBatch,
	TemporaryUploadToken,
} from "@ryot-io/contract/modules/assets/schemas";
import { SetCalendarSourceVisibilityBody } from "@ryot-io/contract/modules/calendar-sources/schemas";
import { CommitConflictCode, CommittedChanges } from "@ryot-io/contract/modules/changes/change-set";
import {
	CollectionResponse,
	CreateCollectionBody,
	CreateMembershipBody,
	DeleteMembershipBody,
	MembershipResponse,
	ReorderMembershipBody,
	ReorderMembershipResponse,
} from "@ryot-io/contract/modules/collections/schemas";
import {
	EntityEditorSaveOutput,
	EntityEditorSaveRequest,
} from "@ryot-io/contract/modules/entities/editor";
import {
	RequestEntityEnrichmentBody,
	RequestEntityEnrichmentResult,
} from "@ryot-io/contract/modules/entities/schemas";
import { RatingScale } from "@ryot-io/contract/modules/events/rating-scale";
import {
	EntityUpdatedFrame,
	MAX_INTEREST_ENTITY_IDS,
} from "@ryot-io/contract/modules/live-updates/messages";
import { RyotQLResponse } from "@ryot-io/contract/modules/ryotql/language";
import {
	DescribeResponse,
	PluginDescribeRequest,
	PluginExecutionRequest,
	PluginExecutionSource,
	type VisitorDescribeRequest,
	type VisitorRequest,
} from "@ryot-io/contract/modules/ryotql/request";
import { EntityId, PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { Entitlements } from "@ryot-io/contract/schema/entitlement";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { HttpUrl, IsoUtcString, strictStruct } from "@ryot-io/contract/schema/utils";
import { WeekDay } from "@ryot-io/i18n/locale";
import { Message } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import { PluginFileSource } from "./files";

export const DEVICE_STORAGE_KEY_MAX_LENGTH = 128;
export const DEVICE_STORAGE_VALUE_MAX_BYTES = 65536;
export const DEVICE_STORAGE_PLUGIN_MAX_BYTES = 1048576;

export const PluginOperationPlainFailureReason = Schema.Literals([
	"transport",
	"operation-failed",
	"entitlement-required",
	"read-only-frame",
	"malformed-result",
]);

export const PluginOperationBridgeErrorReason = Schema.Literals([
	...PluginOperationPlainFailureReason.literals,
	"operation-rejected",
	"changes-conflict",
]);

export type PluginOperationBridgeErrorReason = Schema.Schema.Type<
	typeof PluginOperationBridgeErrorReason
>;

export const PluginAssetBridgeErrorReason = Schema.Literals([
	"transport",
	"asset-failed",
	"malformed-result",
]);

export type PluginAssetBridgeErrorReason = Schema.Schema.Type<typeof PluginAssetBridgeErrorReason>;

export const PluginUploadBridgeErrorReason = Schema.Literals([
	"invalid-request",
	"transport",
	"operation-failed",
	"read-only-frame",
	"malformed-result",
]);

export type PluginUploadBridgeErrorReason = Schema.Schema.Type<
	typeof PluginUploadBridgeErrorReason
>;

/** Why a client capability failed, other than a rejection or a conflict, which carry their detail. */
export const RyotClientPlainErrorReason = Schema.Literals([
	...PluginOperationPlainFailureReason.literals,
	"link-open-failed",
	"activation-required",
	"disposed",
	"protocol",
	"asset-failed",
	"collection-failed",
	"collection-stale",
	"entity-save-failed",
	"query-failed",
	"invalid-input",
	"unsupported-capability",
	"invalid-request",
	"quota",
]);

export type RyotClientPlainErrorReason = Schema.Schema.Type<typeof RyotClientPlainErrorReason>;

export const RyotClientErrorReason = Schema.Literals([
	...RyotClientPlainErrorReason.literals,
	"operation-rejected",
	"changes-conflict",
]);

export type RyotClientErrorReason = Schema.Schema.Type<typeof RyotClientErrorReason>;

export const ExternalLinkRequest = strictStruct({ url: HttpUrl });

export type ExternalLinkRequest = Schema.Schema.Type<typeof ExternalLinkRequest>;

const externalLinkErrorReason = Schema.Literals([
	"invalid-request",
	"link-open-failed",
	"activation-required",
]);

export const ExternalLinkSuccess = strictStruct({ outcome: Schema.Literal("success") });

const externalLinkFailure = strictStruct({
	reason: externalLinkErrorReason,
	outcome: Schema.Literal("failure"),
});

export const ExternalLinkOutcome = Schema.Union([ExternalLinkSuccess, externalLinkFailure]);

export type ExternalLinkOutcome = Schema.Schema.Type<typeof ExternalLinkOutcome>;

export const PluginBridgeExternalLinkRequest = strictStruct({
	...ExternalLinkRequest.fields,
	requestId: Schema.String,
	type: Schema.Literal("external-link-request"),
});

export const PluginBridgeExternalLinkResult = Schema.Union(
	[ExternalLinkSuccess, externalLinkFailure].map((variant) =>
		strictStruct({
			...variant.fields,
			requestId: Schema.String,
			type: Schema.Literal("external-link-result"),
		}),
	),
);

export const PluginCollectionBridgeErrorReason = Schema.Literals([
	"invalid-request",
	"transport",
	"collection-failed",
	"collection-stale",
	"read-only-frame",
	"malformed-result",
]);

export type PluginCollectionBridgeErrorReason = Schema.Schema.Type<
	typeof PluginCollectionBridgeErrorReason
>;

const collectionRequestVariants = [
	strictStruct({ input: CreateCollectionBody, action: Schema.Literal("create") }),
	strictStruct({ input: CreateMembershipBody, action: Schema.Literal("upsert-membership") }),
	strictStruct({ input: DeleteMembershipBody, action: Schema.Literal("remove-membership") }),
	strictStruct({ input: ReorderMembershipBody, action: Schema.Literal("reorder-membership") }),
] as const;

export const PluginCollectionRequest = Schema.Union(collectionRequestVariants);

export type PluginCollectionRequest = Schema.Schema.Type<typeof PluginCollectionRequest>;

export const PluginBridgeCollectionRequest = Schema.Union(
	collectionRequestVariants.map((variant) =>
		strictStruct({
			...variant.fields,
			requestId: Schema.String,
			type: Schema.Literal("collection-request"),
		}),
	),
);

export type PluginBridgeCollectionRequest = Schema.Schema.Type<
	typeof PluginBridgeCollectionRequest
>;

const pluginCollectionSuccessFields = {
	outcome: Schema.Literal("success"),
	response: Schema.Union([CollectionResponse, MembershipResponse, ReorderMembershipResponse]),
};

const pluginCollectionFailureFields = {
	outcome: Schema.Literal("failure"),
	reason: PluginCollectionBridgeErrorReason,
};

const pluginBridgeCollectionResultFields = {
	requestId: Schema.String,
	type: Schema.Literal("collection-result"),
};

export const PluginCollectionOutcome = Schema.Union([
	strictStruct(pluginCollectionSuccessFields),
	strictStruct(pluginCollectionFailureFields),
]);

export type PluginCollectionOutcome = Schema.Schema.Type<typeof PluginCollectionOutcome>;

export const PluginBridgeCollectionResult = Schema.Union([
	strictStruct({ ...pluginCollectionSuccessFields, ...pluginBridgeCollectionResultFields }),
	strictStruct({ ...pluginCollectionFailureFields, ...pluginBridgeCollectionResultFields }),
]);

export type PluginBridgeCollectionResult = Schema.Schema.Type<typeof PluginBridgeCollectionResult>;

export const PluginCalendarSourceVisibilityBridgeErrorReason = Schema.Literals([
	"transport",
	"invalid-request",
	"malformed-result",
]);

export type PluginCalendarSourceVisibilityBridgeErrorReason = Schema.Schema.Type<
	typeof PluginCalendarSourceVisibilityBridgeErrorReason
>;

export const PluginCalendarSourceVisibilityRequest = SetCalendarSourceVisibilityBody;

export type PluginCalendarSourceVisibilityRequest = Schema.Schema.Type<
	typeof PluginCalendarSourceVisibilityRequest
>;

export const PluginBridgeCalendarSourceVisibilityRequest = strictStruct({
	...SetCalendarSourceVisibilityBody.fields,
	requestId: Schema.String,
	type: Schema.Literal("calendar-source-visibility-request"),
});

export type PluginBridgeCalendarSourceVisibilityRequest = Schema.Schema.Type<
	typeof PluginBridgeCalendarSourceVisibilityRequest
>;

const pluginCalendarSourceVisibilitySuccessFields = { outcome: Schema.Literal("success") };

const pluginCalendarSourceVisibilityFailureFields = {
	outcome: Schema.Literal("failure"),
	reason: PluginCalendarSourceVisibilityBridgeErrorReason,
};

const pluginBridgeCalendarSourceVisibilityResultFields = {
	requestId: Schema.String,
	type: Schema.Literal("calendar-source-visibility-result"),
};

export const PluginCalendarSourceVisibilityOutcome = Schema.Union([
	strictStruct(pluginCalendarSourceVisibilitySuccessFields),
	strictStruct(pluginCalendarSourceVisibilityFailureFields),
]);

export type PluginCalendarSourceVisibilityOutcome = Schema.Schema.Type<
	typeof PluginCalendarSourceVisibilityOutcome
>;

export const PluginBridgeCalendarSourceVisibilityResult = Schema.Union([
	strictStruct({
		...pluginCalendarSourceVisibilitySuccessFields,
		...pluginBridgeCalendarSourceVisibilityResultFields,
	}),
	strictStruct({
		...pluginCalendarSourceVisibilityFailureFields,
		...pluginBridgeCalendarSourceVisibilityResultFields,
	}),
]);

export type PluginBridgeCalendarSourceVisibilityResult = Schema.Schema.Type<
	typeof PluginBridgeCalendarSourceVisibilityResult
>;

export const PluginManagedAssetResolution = strictStruct({
	url: HttpUrl,
	expiresAt: IsoUtcString,
	asset: ManagedAssetLocator,
});

export type PluginManagedAssetResolution = Schema.Schema.Type<typeof PluginManagedAssetResolution>;

export const PluginAssetRequest = strictStruct({ assets: ManagedAssetResolutionBatch });

export type PluginAssetRequest = Schema.Schema.Type<typeof PluginAssetRequest>;

export const PluginBridgeAssetRequest = strictStruct({
	requestId: Schema.String,
	assets: ManagedAssetResolutionBatch,
	type: Schema.Literal("asset-request"),
});

export type PluginBridgeAssetRequest = Schema.Schema.Type<typeof PluginBridgeAssetRequest>;

export const PluginBridgeAssetCancel = strictStruct({
	requestId: Schema.String,
	type: Schema.Literal("asset-cancel"),
});

export type PluginBridgeAssetCancel = Schema.Schema.Type<typeof PluginBridgeAssetCancel>;

const pluginAssetSuccessFields = {
	outcome: Schema.Literal("success"),
	resolutions: Schema.Array(PluginManagedAssetResolution),
};

const pluginAssetFailureFields = {
	outcome: Schema.Literal("failure"),
	reason: PluginAssetBridgeErrorReason,
};

const pluginBridgeAssetResultFields = {
	requestId: Schema.String,
	type: Schema.Literal("asset-result"),
};

export const PluginAssetOutcome = Schema.Union([
	strictStruct(pluginAssetSuccessFields),
	strictStruct(pluginAssetFailureFields),
]);

export type PluginAssetOutcome = Schema.Schema.Type<typeof PluginAssetOutcome>;

export const PluginBridgeAssetResult = Schema.Union([
	strictStruct({ ...pluginAssetSuccessFields, ...pluginBridgeAssetResultFields }),
	strictStruct({ ...pluginAssetFailureFields, ...pluginBridgeAssetResultFields }),
]);

export type PluginBridgeAssetResult = Schema.Schema.Type<typeof PluginBridgeAssetResult>;

export const PluginOperationRequest = strictStruct({
	input: JsonValue,
	packageId: PluginPackageId,
	operationSlug: Schema.String,
	submittedAt: Schema.optional(Schema.String),
	idempotencyKey: Schema.optional(Schema.NonEmptyString),
});

export type PluginOperationRequest = Schema.Schema.Type<typeof PluginOperationRequest>;

export const PluginBridgeOperationRequest = strictStruct({
	input: JsonValue,
	requestId: Schema.String,
	packageId: PluginPackageId,
	operationSlug: Schema.String,
	type: Schema.Literal("operation-request"),
	submittedAt: Schema.optional(Schema.String),
	idempotencyKey: Schema.optional(Schema.NonEmptyString),
});

export type PluginBridgeOperationRequest = Schema.Schema.Type<typeof PluginBridgeOperationRequest>;

const pluginOperationSuccessFields = {
	value: JsonValue,
	committed: CommittedChanges,
	outcome: Schema.Literal("success"),
};

/**
 * The ways an operation fails, each with `fields`: a `plain` reason, a rejection with its message, or
 * a commit conflict with its code.
 */
export const pluginOperationFailures = <
	const Fields extends Schema.Struct.Fields,
	Plain extends Schema.Top,
>(
	fields: Fields,
	plain: Plain,
) =>
	[
		strictStruct({ ...fields, reason: plain }),
		strictStruct({
			...fields,
			conflict: CommitConflictCode,
			reason: Schema.Literal("changes-conflict"),
		}),
		strictStruct({ ...fields, message: Message, reason: Schema.Literal("operation-rejected") }),
	] as const;

const pluginOperationFailureFields = { outcome: Schema.Literal("failure") };

const pluginBridgeOperationResultFields = {
	requestId: Schema.String,
	type: Schema.Literal("operation-result"),
};

export const PluginOperationOutcome = Schema.Union([
	strictStruct(pluginOperationSuccessFields),
	...pluginOperationFailures(pluginOperationFailureFields, PluginOperationPlainFailureReason),
]);

export type PluginOperationOutcome = Schema.Schema.Type<typeof PluginOperationOutcome>;

export const PluginBridgeOperationResult = Schema.Union([
	strictStruct({ ...pluginOperationSuccessFields, ...pluginBridgeOperationResultFields }),
	...pluginOperationFailures(
		{ ...pluginOperationFailureFields, ...pluginBridgeOperationResultFields },
		PluginOperationPlainFailureReason,
	),
]);

export type PluginBridgeOperationResult = Schema.Schema.Type<typeof PluginBridgeOperationResult>;

export const PluginEntitySaveBridgeErrorReason = Schema.Literals([
	"transport",
	"invalid-request",
	"entity-save-failed",
	"read-only-frame",
	"malformed-result",
]);

export type PluginEntitySaveBridgeErrorReason = Schema.Schema.Type<
	typeof PluginEntitySaveBridgeErrorReason
>;

export const PluginBridgeEntitySaveRequest = strictStruct({
	...EntityEditorSaveRequest.fields,
	requestId: Schema.String,
	type: Schema.Literal("entity-editor-save-request"),
});

export type PluginBridgeEntitySaveRequest = Schema.Schema.Type<
	typeof PluginBridgeEntitySaveRequest
>;

const pluginEntitySaveSuccessFields = {
	output: EntityEditorSaveOutput,
	outcome: Schema.Literal("success"),
};

const pluginEntitySaveFailureFields = {
	outcome: Schema.Literal("failure"),
	reason: PluginEntitySaveBridgeErrorReason,
};

const pluginBridgeEntitySaveResultFields = {
	requestId: Schema.String,
	type: Schema.Literal("entity-editor-save-result"),
};

export const PluginEntitySaveOutcome = Schema.Union([
	strictStruct(pluginEntitySaveSuccessFields),
	strictStruct(pluginEntitySaveFailureFields),
]);

export type PluginEntitySaveOutcome = Schema.Schema.Type<typeof PluginEntitySaveOutcome>;

export const PluginBridgeEntitySaveResult = Schema.Union([
	strictStruct({ ...pluginEntitySaveSuccessFields, ...pluginBridgeEntitySaveResultFields }),
	strictStruct({ ...pluginEntitySaveFailureFields, ...pluginBridgeEntitySaveResultFields }),
]);

export type PluginBridgeEntitySaveResult = Schema.Schema.Type<typeof PluginBridgeEntitySaveResult>;

export const PluginEnrichmentBridgeErrorReason = Schema.Literals([
	"invalid-request",
	"transport",
	"read-only-frame",
]);

export type PluginEnrichmentBridgeErrorReason = Schema.Schema.Type<
	typeof PluginEnrichmentBridgeErrorReason
>;

export const PluginEnrichmentRequest = strictStruct({
	...RequestEntityEnrichmentBody.fields,
	entityId: EntityId,
});

export type PluginEnrichmentRequest = Schema.Schema.Type<typeof PluginEnrichmentRequest>;

export const PluginBridgeEnrichmentRequest = strictStruct({
	...PluginEnrichmentRequest.fields,
	requestId: Schema.String,
	type: Schema.Literal("enrichment-request"),
});

export type PluginBridgeEnrichmentRequest = Schema.Schema.Type<
	typeof PluginBridgeEnrichmentRequest
>;

const pluginEnrichmentSuccessFields = {
	...RequestEntityEnrichmentResult.fields,
	outcome: Schema.Literal("success"),
};

const pluginEnrichmentFailureFields = {
	outcome: Schema.Literal("failure"),
	reason: PluginEnrichmentBridgeErrorReason,
};

const pluginBridgeEnrichmentResultFields = {
	requestId: Schema.String,
	type: Schema.Literal("enrichment-result"),
};

export const PluginEnrichmentOutcome = Schema.Union([
	strictStruct(pluginEnrichmentSuccessFields),
	strictStruct(pluginEnrichmentFailureFields),
]);

export type PluginEnrichmentOutcome = Schema.Schema.Type<typeof PluginEnrichmentOutcome>;

export const PluginBridgeEnrichmentResult = Schema.Union([
	strictStruct({ ...pluginEnrichmentSuccessFields, ...pluginBridgeEnrichmentResultFields }),
	strictStruct({ ...pluginEnrichmentFailureFields, ...pluginBridgeEnrichmentResultFields }),
]);

export type PluginBridgeEnrichmentResult = Schema.Schema.Type<typeof PluginBridgeEnrichmentResult>;

export const DeviceStorageBridgeErrorReason = Schema.Literals([
	"invalid-request",
	"quota",
	"transport",
]);

export type DeviceStorageBridgeErrorReason = Schema.Schema.Type<
	typeof DeviceStorageBridgeErrorReason
>;

const deviceStorageRequestFields = {
	pluginId: PluginId,
	key: Schema.String.pipe(
		Schema.check(Schema.isMinLength(1), Schema.isMaxLength(DEVICE_STORAGE_KEY_MAX_LENGTH)),
	),
};

const deviceStorageRequestVariants = [
	strictStruct({ ...deviceStorageRequestFields, action: Schema.Literal("get") }),
	strictStruct({ ...deviceStorageRequestFields, value: JsonValue, action: Schema.Literal("set") }),
	strictStruct({ ...deviceStorageRequestFields, action: Schema.Literal("remove") }),
] as const;

export const DeviceStorageRequest = Schema.Union(deviceStorageRequestVariants);

export type DeviceStorageRequest = Schema.Schema.Type<typeof DeviceStorageRequest>;

export const PluginBridgeDeviceStorageRequest = Schema.Union(
	deviceStorageRequestVariants.map((variant) =>
		strictStruct({
			...variant.fields,
			requestId: Schema.String,
			type: Schema.Literal("device-storage-request"),
		}),
	),
);

export type PluginBridgeDeviceStorageRequest = Schema.Schema.Type<
	typeof PluginBridgeDeviceStorageRequest
>;

const deviceStorageSuccessFields = {
	value: Schema.NullOr(JsonValue),
	outcome: Schema.Literal("success"),
};

const deviceStorageFailureFields = {
	outcome: Schema.Literal("failure"),
	reason: DeviceStorageBridgeErrorReason,
};

const pluginBridgeDeviceStorageResultFields = {
	requestId: Schema.String,
	type: Schema.Literal("device-storage-result"),
};

export const DeviceStorageOutcome = Schema.Union([
	strictStruct(deviceStorageSuccessFields),
	strictStruct(deviceStorageFailureFields),
]);

export type DeviceStorageOutcome = Schema.Schema.Type<typeof DeviceStorageOutcome>;

export const PluginBridgeDeviceStorageResult = Schema.Union([
	strictStruct({ ...deviceStorageSuccessFields, ...pluginBridgeDeviceStorageResultFields }),
	strictStruct({ ...deviceStorageFailureFields, ...pluginBridgeDeviceStorageResultFields }),
]);

export type PluginBridgeDeviceStorageResult = Schema.Schema.Type<
	typeof PluginBridgeDeviceStorageResult
>;

export const PluginUserSettingsBridgeErrorReason = Schema.Literals([
	"invalid-request",
	"transport",
]);

export type PluginUserSettingsBridgeErrorReason = Schema.Schema.Type<
	typeof PluginUserSettingsBridgeErrorReason
>;

export const PluginUserSettingsRequest = strictStruct({ pluginId: PluginId });

export type PluginUserSettingsRequest = Schema.Schema.Type<typeof PluginUserSettingsRequest>;

export const PluginBridgeUserSettingsRequest = strictStruct({
	...PluginUserSettingsRequest.fields,
	requestId: Schema.String,
	type: Schema.Literal("user-settings-request"),
});

export type PluginBridgeUserSettingsRequest = Schema.Schema.Type<
	typeof PluginBridgeUserSettingsRequest
>;

const pluginUserSettingsSuccessFields = {
	outcome: Schema.Literal("success"),
	settings: Schema.Record(Schema.String, JsonValue),
};

const pluginUserSettingsFailureFields = {
	outcome: Schema.Literal("failure"),
	reason: PluginUserSettingsBridgeErrorReason,
};

const pluginBridgeUserSettingsResultFields = {
	requestId: Schema.String,
	type: Schema.Literal("user-settings-result"),
};

export const PluginUserSettingsOutcome = Schema.Union([
	strictStruct(pluginUserSettingsSuccessFields),
	strictStruct(pluginUserSettingsFailureFields),
]);

export type PluginUserSettingsOutcome = Schema.Schema.Type<typeof PluginUserSettingsOutcome>;

export const PluginBridgeUserSettingsResult = Schema.Union([
	strictStruct({ ...pluginUserSettingsSuccessFields, ...pluginBridgeUserSettingsResultFields }),
	strictStruct({ ...pluginUserSettingsFailureFields, ...pluginBridgeUserSettingsResultFields }),
]);

export type PluginBridgeUserSettingsResult = Schema.Schema.Type<
	typeof PluginBridgeUserSettingsResult
>;

export const PluginUserPreferences = strictStruct({
	timeZone: TimeZone,
	weekStart: WeekDay,
	ratingScale: RatingScale,
});

export type PluginUserPreferences = Schema.Schema.Type<typeof PluginUserPreferences>;

export const PluginAccount = strictStruct({
	entitlements: Entitlements,
	preferences: PluginUserPreferences,
});

export type PluginAccount = Schema.Schema.Type<typeof PluginAccount>;

export const PluginAccountBridgeErrorReason = Schema.Literals(["invalid-request", "transport"]);

export type PluginAccountBridgeErrorReason = Schema.Schema.Type<
	typeof PluginAccountBridgeErrorReason
>;

export const PluginBridgeAccountRequest = strictStruct({
	requestId: Schema.String,
	type: Schema.Literal("account-request"),
});

export type PluginBridgeAccountRequest = Schema.Schema.Type<typeof PluginBridgeAccountRequest>;

const pluginAccountSuccessFields = { account: PluginAccount, outcome: Schema.Literal("success") };

const pluginAccountFailureFields = {
	outcome: Schema.Literal("failure"),
	reason: PluginAccountBridgeErrorReason,
};

const pluginBridgeAccountResultFields = {
	requestId: Schema.String,
	type: Schema.Literal("account-result"),
};

export const PluginAccountOutcome = Schema.Union([
	strictStruct(pluginAccountSuccessFields),
	strictStruct(pluginAccountFailureFields),
]);

export type PluginAccountOutcome = Schema.Schema.Type<typeof PluginAccountOutcome>;

export const PluginBridgeAccountResult = Schema.Union([
	strictStruct({ ...pluginAccountSuccessFields, ...pluginBridgeAccountResultFields }),
	strictStruct({ ...pluginAccountFailureFields, ...pluginBridgeAccountResultFields }),
]);

export type PluginBridgeAccountResult = Schema.Schema.Type<typeof PluginBridgeAccountResult>;

const pluginUploadFileFields = {
	fileName: Schema.String,
	source: PluginFileSource,
	contentType: Schema.String,
};

const pluginUploadRequestVariants = [
	strictStruct({ ...pluginUploadFileFields, action: Schema.Literal("temporary") }),
	strictStruct({ ...pluginUploadFileFields, action: Schema.Literal("permanent") }),
] as const;

export const PluginUploadRequest = Schema.Union(pluginUploadRequestVariants);

export type PluginUploadRequest = Schema.Schema.Type<typeof PluginUploadRequest>;

export const PluginBridgeUploadRequest = Schema.Union(
	pluginUploadRequestVariants.map((variant) =>
		strictStruct({
			...variant.fields,
			requestId: Schema.String,
			type: Schema.Literal("upload-request"),
		}),
	),
);

export type PluginBridgeUploadRequest = Schema.Schema.Type<typeof PluginBridgeUploadRequest>;

const pluginUploadResultVariants = [
	strictStruct({ token: TemporaryUploadToken, action: Schema.Literal("temporary") }),
	strictStruct({ asset: ManagedAssetLocator, action: Schema.Literal("permanent") }),
] as const;

export const PluginUploadResult = Schema.Union(pluginUploadResultVariants);

export type PluginUploadResult = Schema.Schema.Type<typeof PluginUploadResult>;

const pluginUploadSuccessVariants = pluginUploadResultVariants.map((variant) =>
	strictStruct({ ...variant.fields, outcome: Schema.Literal("success") }),
);

const pluginUploadFailureFields = {
	outcome: Schema.Literal("failure"),
	reason: PluginUploadBridgeErrorReason,
};

const pluginBridgeUploadResultFields = {
	requestId: Schema.String,
	type: Schema.Literal("upload-result"),
};

export const PluginUploadOutcome = Schema.Union([
	...pluginUploadSuccessVariants,
	strictStruct(pluginUploadFailureFields),
]);

export type PluginUploadOutcome = Schema.Schema.Type<typeof PluginUploadOutcome>;

export const PluginBridgeUploadResult = Schema.Union([
	...pluginUploadSuccessVariants.map((variant) =>
		strictStruct({ ...variant.fields, ...pluginBridgeUploadResultFields }),
	),
	strictStruct({ ...pluginUploadFailureFields, ...pluginBridgeUploadResultFields }),
]);

export type PluginBridgeUploadResult = Schema.Schema.Type<typeof PluginBridgeUploadResult>;

export const PluginRyotQLFailureReason = Schema.Literals([
	"query-failed",
	"transport",
	"entitlement-required",
]);

export type PluginRyotQLFailureReason = Schema.Schema.Type<typeof PluginRyotQLFailureReason>;

export const PluginBridgeExecutionSource = Schema.Union([
	...PluginExecutionSource.members,
	strictStruct({ query: Schema.NonEmptyString, kind: Schema.Literal("kernel") }),
]);

export type PluginBridgeExecutionSource = Schema.Schema.Type<typeof PluginBridgeExecutionSource>;

export const PluginBridgeExecutionRequest = strictStruct({
	...PluginExecutionRequest.fields,
	source: PluginBridgeExecutionSource,
});

export type PluginBridgeExecutionRequest = Schema.Schema.Type<typeof PluginBridgeExecutionRequest>;

export const PluginBridgeDescribeRequest = strictStruct({
	...PluginDescribeRequest.fields,
	source: PluginBridgeExecutionSource,
});

export type PluginBridgeDescribeRequest = Schema.Schema.Type<typeof PluginBridgeDescribeRequest>;

const ryotqlRequestFields = { requestId: Schema.String, type: Schema.Literal("ryotql-request") };
export const PluginBridgeRyotQLRequest = Schema.Union([
	strictStruct({
		...ryotqlRequestFields,
		action: Schema.Literal("execute"),
		request: PluginBridgeExecutionRequest,
	}),
	strictStruct({
		...ryotqlRequestFields,
		action: Schema.Literal("describe"),
		request: PluginBridgeDescribeRequest,
	}),
]);

export type PluginBridgeRyotQLRequest = Schema.Schema.Type<typeof PluginBridgeRyotQLRequest>;

export type PluginRyotQLRequest =
	| { readonly action: "execute"; readonly request: PluginExecutionRequest }
	| { readonly request: VisitorRequest; readonly action: "publication-execute" }
	| { readonly action: "describe"; readonly request: typeof PluginDescribeRequest.Type }
	| { readonly action: "publication-describe"; readonly request: VisitorDescribeRequest };

export const PluginBridgeRyotQLCancel = strictStruct({
	requestId: Schema.String,
	type: Schema.Literal("ryotql-cancel"),
});

export type PluginBridgeRyotQLCancel = Schema.Schema.Type<typeof PluginBridgeRyotQLCancel>;

const pluginRyotQLSuccessFields = {
	outcome: Schema.Literal("success"),
	response: Schema.Union([RyotQLResponse, DescribeResponse]),
};

const pluginRyotQLFailureFields = {
	reason: PluginRyotQLFailureReason,
	outcome: Schema.Literal("failure"),
};

const pluginBridgeRyotQLResultFields = {
	requestId: Schema.String,
	type: Schema.Literal("ryotql-result"),
};

export const PluginRyotQLOutcome = Schema.Union([
	strictStruct(pluginRyotQLSuccessFields),
	strictStruct(pluginRyotQLFailureFields),
]);

export type PluginRyotQLOutcome = Schema.Schema.Type<typeof PluginRyotQLOutcome>;

export const PluginBridgeRyotQLResult = Schema.Union([
	strictStruct({ ...pluginRyotQLSuccessFields, ...pluginBridgeRyotQLResultFields }),
	strictStruct({ ...pluginRyotQLFailureFields, ...pluginBridgeRyotQLResultFields }),
]);

export type PluginBridgeRyotQLResult = Schema.Schema.Type<typeof PluginBridgeRyotQLResult>;

export const EntityWatch = strictStruct({
	visible: Schema.Array(EntityId),
	foreground: Schema.Array(EntityId),
});

export type EntityWatch = Schema.Codec.Encoded<typeof EntityWatch>;

export const PluginBridgeEntityWatch = strictStruct({
	...EntityWatch.fields,
	type: Schema.Literal("entity-watches"),
}).pipe(
	Schema.check(
		Schema.makeFilter(
			({ visible, foreground }) =>
				foreground.length + visible.length <= MAX_INTEREST_ENTITY_IDS ||
				"Too many entity interests",
		),
	),
);

export type PluginBridgeEntityWatch = Schema.Schema.Type<typeof PluginBridgeEntityWatch>;

export const PluginBridgeEntityUpdated = strictStruct(EntityUpdatedFrame.fields);

export type PluginBridgeEntityUpdated = Schema.Schema.Type<typeof PluginBridgeEntityUpdated>;
