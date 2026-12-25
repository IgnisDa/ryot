import type { ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import type { EntityEditorSaveRequest } from "@ryot-io/contract/modules/entities/editor";
import type { EntityUpdatedMessage } from "@ryot-io/contract/modules/live-updates/messages";
import type { PluginIdentityReference } from "@ryot-io/contract/modules/plugins/references";
import type {
	PluginDescribeRequest,
	PluginExecutionRequest,
} from "@ryot-io/contract/modules/ryotql/request";
import type { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import type {
	AddToCollectionRequest,
	BackgroundSubmissionOutcome,
	ChangeCollectionMembersRequest,
	DeviceStorageRequest,
	EditCollectionRequest,
	EntityWatch,
	ExternalLinkRequest,
	ManageCollectionReviewsRequest,
	ManageRemindersRequest,
	PickEntityRequest,
	PluginBackgroundOperationRequest,
	PluginCalendarSourceVisibilityRequest,
	PluginCollectionRequest,
	PluginDeviceRequest,
	PluginEnrichmentRequest,
	PluginIosLiveActivityRequest,
	PluginManagedAssetResolution,
	PluginOperationRequest,
	PluginPageSearchUpdate,
	PluginThemeSnapshot,
	PluginUploadRequest,
	ReportEntityRequest,
	ShareRequest,
} from "@ryot-io/plugin-client-contract";
import type { OperationContract } from "@ryot-io/plugin-kit/operations";
import type { Effect, Schema } from "effect";

import type { RyotClientError } from "./errors";
import type { RyotNavigationTarget } from "./navigation-target";

export type RyotThemeSnapshot = PluginThemeSnapshot;
export type RyotPageSearchUpdate = PluginPageSearchUpdate;

export type DeviceStorageAdapterRequest = DeviceStorageRequest;
export type CollectionAdapterRequest = PluginCollectionRequest;

export type ManagedAssetResolution = PluginManagedAssetResolution;
export type RyotShareRequest = Schema.Codec.Encoded<typeof ShareRequest>;

export type EntityUpdate = Schema.Codec.Encoded<typeof EntityUpdatedMessage>;
export type OverlayState = { readonly count: number; readonly guarded: boolean };
export type RyotPickEntityRequest = Schema.Codec.Encoded<typeof PickEntityRequest>;

export type RyotReportEntityRequest = Schema.Codec.Encoded<typeof ReportEntityRequest>;
export type RyotEditCollectionRequest = Schema.Codec.Encoded<typeof EditCollectionRequest>;
export type RyotAddToCollectionRequest = Schema.Codec.Encoded<typeof AddToCollectionRequest>;
export type RyotManageRemindersRequest = Schema.Codec.Encoded<typeof ManageRemindersRequest>;
export type RyotManageCollectionReviewsRequest = Schema.Codec.Encoded<
	typeof ManageCollectionReviewsRequest
>;

export type RyotChangeCollectionMembersRequest = Schema.Codec.Encoded<
	typeof ChangeCollectionMembersRequest
>;

export type FileUploadRequest = Omit<
	Extract<PluginUploadRequest, { readonly action: "temporary" }>,
	"action"
>;

export type BackgroundSettlement = {
	readonly submissionId: string;
	readonly outcome: BackgroundSubmissionOutcome;
};
export type EntityWatchSubscription = {
	readonly dispose: () => void;
	readonly update: (interest: EntityWatch) => void;
};
export type OperationAdapterRequest = Omit<OperationRequest, "operationSlug"> & {
	readonly slug: OperationRequest["operationSlug"];
};
export type BackgroundOperationAdapterRequest = Omit<
	BackgroundOperationRequest,
	"operationSlug"
> & { readonly slug: BackgroundOperationRequest["operationSlug"] };

export type BackgroundOperationInvocation<Input extends Schema.Codec<unknown, unknown>> = Omit<
	BackgroundOperationRequest,
	"input" | "packageId" | "operationSlug"
> & {
	readonly input: NoInfer<Input["Type"]>;
	readonly contract: OperationContract<Input, Schema.Codec<unknown, unknown>>;
};

export type OperationInvocation<
	Input extends Schema.Codec<unknown, unknown>,
	Output extends Schema.Codec<unknown, unknown>,
> = Omit<OperationRequest, "input" | "packageId" | "operationSlug"> & {
	readonly refreshOnSuccess?: boolean;
	readonly input: NoInfer<Input["Type"]>;
	readonly contract: OperationContract<Input, Output>;
};

export type RyotClientAdapter = {
	readonly readAccount?: () => Effect.Effect<unknown, RyotClientError>;
	readonly share?: (request: ShareRequest) => Effect.Effect<unknown, RyotClientError>;
	readonly navigate?: (mode: "push" | "replace", target: RyotNavigationTarget) => void;
	readonly registerFlush?: (flush: () => Effect.Effect<void, RyotClientError>) => () => void;
	readonly upload: (request: PluginUploadRequest) => Effect.Effect<unknown, RyotClientError>;
	readonly device?: (request: PluginDeviceRequest) => Effect.Effect<unknown, RyotClientError>;
	readonly readUserSettings?: (pluginId: PluginId) => Effect.Effect<unknown, RyotClientError>;
	readonly query: (request: PluginExecutionRequest) => Effect.Effect<unknown, RyotClientError>;
	readonly subscribeBackgroundSettled?: (listener: (settlement: unknown) => void) => () => void;
	readonly pickEntity?: (request: PickEntityRequest) => Effect.Effect<unknown, RyotClientError>;
	readonly navigatePageSearch?: (mode: "push" | "replace", update: RyotPageSearchUpdate) => void;
	readonly describe?: (request: PluginDescribeRequest) => Effect.Effect<unknown, RyotClientError>;
	readonly reportEntity?: (request: ReportEntityRequest) => Effect.Effect<unknown, RyotClientError>;
	readonly saveEntity?: (
		request: EntityEditorSaveRequest,
	) => Effect.Effect<unknown, RyotClientError>;
	readonly openExternalLink?: (
		request: ExternalLinkRequest,
	) => Effect.Effect<unknown, RyotClientError>;
	readonly editCollection?: (
		request: EditCollectionRequest,
	) => Effect.Effect<unknown, RyotClientError>;
	readonly addToCollection?: (
		request: AddToCollectionRequest,
	) => Effect.Effect<unknown, RyotClientError>;
	readonly manageReminders?: (
		request: ManageRemindersRequest,
	) => Effect.Effect<unknown, RyotClientError>;
	readonly invokeOperation?: (
		request: OperationAdapterRequest,
	) => Effect.Effect<unknown, RyotClientError>;
	readonly mutateCollection?: (
		request: CollectionAdapterRequest,
	) => Effect.Effect<unknown, RyotClientError>;
	readonly requestEnrichment?: (
		request: PluginEnrichmentRequest,
	) => Effect.Effect<unknown, RyotClientError>;
	readonly resolveAssets?: (
		assets: readonly ManagedAssetLocator[],
	) => Effect.Effect<unknown, RyotClientError>;
	readonly iosLiveActivity?: (
		request: PluginIosLiveActivityRequest,
	) => Effect.Effect<unknown, RyotClientError>;
	readonly accessDeviceStorage?: (
		request: DeviceStorageAdapterRequest,
	) => Effect.Effect<unknown, RyotClientError>;
	readonly theme?: {
		readonly getSnapshot: () => unknown;
		readonly subscribe: (listener: () => void) => () => void;
	};
	readonly submitBackground?: (
		request: BackgroundOperationAdapterRequest,
	) => Effect.Effect<unknown, RyotClientError>;
	readonly pluginIdentity?: (
		packageId: PluginPackageId,
	) => Extract<PluginIdentityReference, { readonly kind: "local" }>;
	readonly manageCollectionReviews?: (
		request: ManageCollectionReviewsRequest,
	) => Effect.Effect<unknown, RyotClientError>;
	readonly changeCollectionMembers?: (
		request: ChangeCollectionMembersRequest,
	) => Effect.Effect<unknown, RyotClientError>;
	readonly watchEntities?: (
		interest: EntityWatch,
		onUpdate: (update: EntityUpdate) => void,
	) => EntityWatchSubscription;
	readonly setCalendarSourceVisibility?: (
		request: PluginCalendarSourceVisibilityRequest,
	) => Effect.Effect<unknown, RyotClientError>;
	readonly overlays?: {
		readonly setState: (state: OverlayState) => void;
		readonly setDismissHandler: (handler: () => boolean) => void;
	};
};

type OperationRequest = Schema.Codec.Encoded<typeof PluginOperationRequest>;

type BackgroundOperationRequest = Schema.Codec.Encoded<typeof PluginBackgroundOperationRequest>;
