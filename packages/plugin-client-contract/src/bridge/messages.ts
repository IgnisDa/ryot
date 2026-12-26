import { Schema } from "effect";

import {
	PluginBridgeBackgroundOperationAccepted,
	PluginBridgeBackgroundOperationRequest,
	PluginBridgeBackgroundOperationSettled,
} from "./background-submissions";
import {
	PluginBridgeAccountRequest,
	PluginBridgeAccountResult,
	PluginBridgeAssetCancel,
	PluginBridgeAssetRequest,
	PluginBridgeAssetResult,
	PluginBridgeCalendarSourceVisibilityRequest,
	PluginBridgeCalendarSourceVisibilityResult,
	PluginBridgeCollectionRequest,
	PluginBridgeCollectionResult,
	PluginBridgeDeviceStorageRequest,
	PluginBridgeDeviceStorageResult,
	PluginBridgeEnrichmentRequest,
	PluginBridgeEnrichmentResult,
	PluginBridgeEntitySaveRequest,
	PluginBridgeEntitySaveResult,
	PluginBridgeEntityUpdated,
	PluginBridgeEntityWatch,
	PluginBridgeExternalLinkRequest,
	PluginBridgeExternalLinkResult,
	PluginBridgeOperationRequest,
	PluginBridgeOperationResult,
	PluginBridgeRyotQLCancel,
	PluginBridgeRyotQLRequest,
	PluginBridgeRyotQLResult,
	PluginBridgeUploadRequest,
	PluginBridgeUploadResult,
	PluginBridgeUserSettingsRequest,
	PluginBridgeUserSettingsResult,
} from "./capabilities";
import {
	PluginBridgeDeviceRequest,
	PluginBridgeDeviceResult,
	PluginBridgeFlushRequest,
	PluginBridgeFlushResult,
	PluginBridgePersistenceState,
} from "./device";
import {
	PluginBridgeIosLiveActivityRequest,
	PluginBridgeIosLiveActivityResult,
} from "./ios-live-activities";
import {
	PluginBridgeAddToCollectionScreen,
	PluginBridgeAddToCollectionScreenCancel,
	PluginBridgeAddToCollectionScreenResult,
	PluginBridgeCapture,
	PluginBridgeCaptureResult,
	PluginBridgeChangeCollectionMembersScreen,
	PluginBridgeChangeCollectionMembersScreenCancel,
	PluginBridgeChangeCollectionMembersScreenResult,
	PluginBridgeContentHeight,
	PluginBridgeDismissOverlay,
	PluginBridgeDismissOverlayResult,
	PluginBridgeDocument,
	PluginBridgeEditCollectionScreen,
	PluginBridgeEditCollectionScreenCancel,
	PluginBridgeEditCollectionScreenResult,
	PluginBridgeHeader,
	PluginBridgeKernelShortcut,
	PluginBridgeLifecycleClose,
	PluginBridgeLocale,
	PluginBridgeLocation,
	PluginBridgeManageCollectionReviewsScreen,
	PluginBridgeManageCollectionReviewsScreenCancel,
	PluginBridgeManageCollectionReviewsScreenResult,
	PluginBridgeManageRemindersScreen,
	PluginBridgeManageRemindersScreenCancel,
	PluginBridgeManageRemindersScreenResult,
	PluginBridgeNavigate,
	PluginBridgeNavigateBack,
	PluginBridgeOpenDrawer,
	PluginBridgeOverlayState,
	PluginBridgePageRefresh,
	PluginBridgePageSearch,
	PluginBridgePageShortcutPress,
	PluginBridgePageShortcuts,
	PluginBridgePickEntityScreen,
	PluginBridgePickEntityScreenCancel,
	PluginBridgePickEntityScreenResult,
	PluginBridgeReportEntityScreen,
	PluginBridgeReportEntityScreenCancel,
	PluginBridgeReportEntityScreenResult,
	PluginBridgeScreenState,
	PluginBridgeShareScreen,
	PluginBridgeShareScreenCancel,
	PluginBridgeShareScreenResult,
	PluginBridgeTheme,
	PluginBridgeViewport,
} from "./lifecycle";

export const PluginBridgeClientMessage = Schema.Union([
	PluginBridgeIosLiveActivityRequest,
	PluginBridgeDeviceRequest,
	PluginBridgeFlushResult,
	PluginBridgePersistenceState,
	PluginBridgeExternalLinkRequest,
	PluginBridgeHeader,
	PluginBridgeNavigate,
	PluginBridgePageSearch,
	PluginBridgeOpenDrawer,
	PluginBridgeScreenState,
	PluginBridgeAssetCancel,
	PluginBridgeAssetRequest,
	PluginBridgeRyotQLCancel,
	PluginBridgeNavigateBack,
	PluginBridgeOverlayState,
	PluginBridgeContentHeight,
	PluginBridgeRyotQLRequest,
	PluginBridgeUploadRequest,
	PluginBridgePageShortcuts,
	PluginBridgeLifecycleClose,
	PluginBridgeKernelShortcut,
	PluginBridgeEntityWatch,
	PluginBridgeDeviceStorageRequest,
	PluginBridgeUserSettingsRequest,
	PluginBridgeAccountRequest,
	PluginBridgeEnrichmentRequest,
	PluginBridgeOperationRequest,
	PluginBridgeBackgroundOperationRequest,
	PluginBridgeEntitySaveRequest,
	PluginBridgeCollectionRequest,
	PluginBridgeCalendarSourceVisibilityRequest,
	PluginBridgeDismissOverlayResult,
	PluginBridgeCaptureResult,
	PluginBridgePickEntityScreen,
	PluginBridgePickEntityScreenCancel,
	PluginBridgeEditCollectionScreen,
	PluginBridgeEditCollectionScreenCancel,
	PluginBridgeAddToCollectionScreen,
	PluginBridgeAddToCollectionScreenCancel,
	PluginBridgeManageRemindersScreen,
	PluginBridgeManageCollectionReviewsScreen,
	PluginBridgeManageRemindersScreenCancel,
	PluginBridgeReportEntityScreen,
	PluginBridgeReportEntityScreenCancel,
	PluginBridgeShareScreen,
	PluginBridgeShareScreenCancel,
	PluginBridgeManageCollectionReviewsScreenCancel,
	PluginBridgeChangeCollectionMembersScreen,
	PluginBridgeChangeCollectionMembersScreenCancel,
]);

export type PluginBridgeClientMessage = Schema.Schema.Type<typeof PluginBridgeClientMessage>;

export const PluginBridgeHostMessage = Schema.Union([
	PluginBridgeIosLiveActivityResult,
	PluginBridgeDeviceResult,
	PluginBridgeFlushRequest,
	PluginBridgeExternalLinkResult,
	PluginBridgeDocument,
	PluginBridgeTheme,
	PluginBridgeLocale,
	PluginBridgeLocation,
	PluginBridgeViewport,
	PluginBridgeAssetResult,
	PluginBridgePageRefresh,
	PluginBridgeRyotQLResult,
	PluginBridgeUploadResult,
	PluginBridgeEntityUpdated,
	PluginBridgeLifecycleClose,
	PluginBridgeDismissOverlay,
	PluginBridgeCapture,
	PluginBridgeDeviceStorageResult,
	PluginBridgeUserSettingsResult,
	PluginBridgeAccountResult,
	PluginBridgeEnrichmentResult,
	PluginBridgeOperationResult,
	PluginBridgeBackgroundOperationAccepted,
	PluginBridgeBackgroundOperationSettled,
	PluginBridgeEntitySaveResult,
	PluginBridgeCollectionResult,
	PluginBridgeCalendarSourceVisibilityResult,
	PluginBridgePickEntityScreenResult,
	PluginBridgeEditCollectionScreenResult,
	PluginBridgeAddToCollectionScreenResult,
	PluginBridgeManageRemindersScreenResult,
	PluginBridgeReportEntityScreenResult,
	PluginBridgeShareScreenResult,
	PluginBridgeManageCollectionReviewsScreenResult,
	PluginBridgeChangeCollectionMembersScreenResult,
	PluginBridgePageShortcutPress,
]);

export type PluginBridgeHostMessage = Schema.Schema.Type<typeof PluginBridgeHostMessage>;

export type HostScreenRequest = Extract<
	PluginBridgeClientMessage,
	{ readonly type: `${string}-screen` }
>;

export type BridgeCancel = Extract<
	PluginBridgeClientMessage,
	{ readonly requestId: string; readonly type: `${string}-cancel` }
>;

export type HostScreenOutcome = Extract<
	PluginBridgeHostMessage,
	{ readonly outcome: "success"; readonly type: `${string}-screen-result` }
>["value"];

type BridgeRequestType = BridgeRequest["type"];

type Capability<Type> = Type extends `${infer Name}-request` ? Name : Type;

type CancelType<Type> = Extract<BridgeCancel["type"], `${string & Capability<Type>}-cancel`>;
type ResultType<Type> = Type extends "background-operation-request"
	? "background-operation-accepted"
	: `${string & Capability<Type>}-result`;
type BridgeRequest = Extract<
	PluginBridgeClientMessage,
	{ readonly requestId: string; readonly type: `${string}-request` | HostScreenRequest["type"] }
>;

export const bridgeRequests = {
	"device-request": ["device-result"],
	"upload-request": ["upload-result"],
	"account-request": ["account-result"],
	"operation-request": ["operation-result"],
	"collection-request": ["collection-result"],
	"enrichment-request": ["enrichment-result"],
	"asset-request": ["asset-result", "asset-cancel"],
	"external-link-request": ["external-link-result"],
	"user-settings-request": ["user-settings-result"],
	"device-storage-request": ["device-storage-result"],
	"ryotql-request": ["ryotql-result", "ryotql-cancel"],
	"ios-live-activity-request": ["ios-live-activity-result"],
	"entity-editor-save-request": ["entity-editor-save-result"],
	"share-screen": ["share-screen-result", "share-screen-cancel"],
	"background-operation-request": ["background-operation-accepted"],
	"calendar-source-visibility-request": ["calendar-source-visibility-result"],
	"pick-entity-screen": ["pick-entity-screen-result", "pick-entity-screen-cancel"],
	"report-entity-screen": ["report-entity-screen-result", "report-entity-screen-cancel"],
	"edit-collection-screen": ["edit-collection-screen-result", "edit-collection-screen-cancel"],
	"manage-reminders-screen": ["manage-reminders-screen-result", "manage-reminders-screen-cancel"],
	"add-to-collection-screen": [
		"add-to-collection-screen-result",
		"add-to-collection-screen-cancel",
	],
	"change-collection-members-screen": [
		"change-collection-members-screen-result",
		"change-collection-members-screen-cancel",
	],
	"manage-collection-reviews-screen": [
		"manage-collection-reviews-screen-result",
		"manage-collection-reviews-screen-cancel",
	],
} satisfies {
	[Type in BridgeRequestType]: [
		Extract<PluginBridgeHostMessage["type"], ResultType<Type>>,
		...([CancelType<Type>] extends [never] ? [] : [CancelType<Type>]),
	];
};

export type BridgeRequestInput<Request = BridgeRequest> = Request extends BridgeRequest
	? Omit<Request, "requestId">
	: never;

export type BridgeResult<Type extends BridgeRequestType = BridgeRequestType> = Extract<
	PluginBridgeHostMessage,
	{ readonly type: (typeof bridgeRequests)[Type][0] }
>;

export const bridgeCapability = (type: BridgeRequestType) => type.replace(/-request$/, "");
