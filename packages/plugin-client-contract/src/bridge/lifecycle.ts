import { ProviderLibraryMembership } from "@ryot-io/contract/modules/entity-providers/schemas";
import { EntitySchemaReference } from "@ryot-io/contract/modules/plugins/references";
import { ShareTarget } from "@ryot-io/contract/modules/publishing/schemas";
import { EntityId } from "@ryot-io/contract/schema/brands";
import { strictStruct } from "@ryot-io/contract/schema/utils";
import { NamespaceCatalog } from "@ryot-io/i18n/catalog";
import { LocaleTag, TextDirection } from "@ryot-io/i18n/locale";
import { Message, MessageNamespace } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import { ClientCompositionMetadata, clientVersionFields } from "../artifact";
import {
	ClientPageContext,
	KernelShortcut,
	MAX_PAGE_SHORTCUTS,
	PluginLeadingIntent,
	PluginLogicalLocation,
	PluginNavigationTarget,
} from "../navigation";
import { RyotClientPlainErrorReason } from "./capabilities";
import { PluginFileSource } from "./files";

export const CLIENT_BRIDGE_MAX_PENDING_REQUESTS = 64;
export const CLIENT_BRIDGE_BOOTSTRAP = "ryot-client-bootstrap";
export const CLIENT_BRIDGE_NONCE_ELEMENT_ID = "ryot-client-bridge-nonce";

export const PluginBridgeBootstrapProof = strictStruct({
	nonce: Schema.String,
	composition: ClientCompositionMetadata,
});

export type PluginBridgeBootstrapProof = typeof PluginBridgeBootstrapProof.Type;

export const CLIENT_PAGE_ROOT_ELEMENT_ID = "app";
export const CLIENT_COMPOSITION_DESCRIPTOR_ELEMENT_ID = "ryot-client-composition";
export const CLIENT_COMPOSITION_METADATA_ELEMENT_ID = "ryot-client-composition-metadata";

export const PluginThemeMode = Schema.Literals(["light", "dark"]);

export type PluginThemeMode = Schema.Schema.Type<typeof PluginThemeMode>;

export const PluginThemeSnapshot = strictStruct({ resolvedMode: PluginThemeMode });

export type PluginThemeSnapshot = Schema.Schema.Type<typeof PluginThemeSnapshot>;

const pluginBridgeIdentityFields = {
	sessionId: Schema.String,
	compositionHash: Schema.String,
	...clientVersionFields,
};

const pluginSafeAreaInset = Schema.Finite.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)));

export const PluginBridgeCatalog = strictStruct({ ...NamespaceCatalog.fields, locale: LocaleTag });

export type PluginBridgeCatalog = Schema.Schema.Type<typeof PluginBridgeCatalog>;

/**
 * The host's catalogs for the locale's fallback chain: the kernel's and every listed plugin's.
 * `pendingNamespaces` lists the namespaces whose catalogs are still loading.
 */
const pluginBridgeLocaleFields = {
	locale: LocaleTag,
	dir: TextDirection,
	catalogs: Schema.Array(PluginBridgeCatalog),
	pendingNamespaces: Schema.Array(MessageNamespace),
};

export const PluginBridgeInit = strictStruct({
	...pluginBridgeIdentityFields,
	...pluginBridgeLocaleFields,
	mode: PluginThemeMode,
	inline: Schema.Boolean,
	documentKey: Schema.String,
	safeAreaTop: pluginSafeAreaInset,
	safeAreaBottom: pluginSafeAreaInset,
	page: Schema.optional(ClientPageContext),
});

export type PluginBridgeInit = Schema.Schema.Type<typeof PluginBridgeInit>;

export const PluginBridgeReady = strictStruct(pluginBridgeIdentityFields);

export type PluginBridgeReady = Schema.Schema.Type<typeof PluginBridgeReady>;

export const PluginBridgeLocation = strictStruct({
	index: Schema.Int,
	key: Schema.String,
	compact: Schema.Boolean,
	edgeBack: Schema.Boolean,
	leading: PluginLeadingIntent,
	location: PluginLogicalLocation,
	type: Schema.Literal("location"),
});

export type PluginBridgeLocation = Schema.Schema.Type<typeof PluginBridgeLocation>;

export const PluginBridgeDocument = strictStruct({
	documentKey: Schema.String,
	type: Schema.Literal("document"),
	navigation: PluginBridgeLocation,
	page: Schema.optional(ClientPageContext),
});

export type PluginBridgeDocument = Schema.Schema.Type<typeof PluginBridgeDocument>;

export const PluginBridgeNavigateBack = strictStruct({ type: Schema.Literal("navigate-back") });

export type PluginBridgeNavigateBack = Schema.Schema.Type<typeof PluginBridgeNavigateBack>;

export const PluginBridgeOverlayState = strictStruct({
	type: Schema.Literal("overlay-state"),
	/** Every open overlay, each of which one Back closes. */
	count: Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
	/** How many of them cover the screen, unlike a menu. */
	covering: Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
});

export type PluginBridgeOverlayState = Schema.Schema.Type<typeof PluginBridgeOverlayState>;

/** The active screen's content height in CSS pixels, which an auto-height host sizes its frame to. */
export const PluginBridgeContentHeight = strictStruct({
	type: Schema.Literal("content-height"),
	height: Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
});

export type PluginBridgeContentHeight = Schema.Schema.Type<typeof PluginBridgeContentHeight>;

export const PluginBridgeDismissOverlay = strictStruct({
	requestId: Schema.String,
	type: Schema.Literal("dismiss-overlay"),
});

export type PluginBridgeDismissOverlay = Schema.Schema.Type<typeof PluginBridgeDismissOverlay>;

export const PluginBridgeDismissOverlayResult = strictStruct({
	requestId: Schema.String,
	type: Schema.Literal("dismiss-overlay-result"),
});

export type PluginBridgeDismissOverlayResult = Schema.Schema.Type<
	typeof PluginBridgeDismissOverlayResult
>;

export const PluginBridgeCapture = strictStruct({
	requestId: Schema.String,
	type: Schema.Literal("capture"),
});

export type PluginBridgeCapture = Schema.Schema.Type<typeof PluginBridgeCapture>;

const captureResultFields = { requestId: Schema.String, type: Schema.Literal("capture-result") };

export const PluginBridgeCaptureResult = Schema.Union([
	strictStruct({
		...captureResultFields,
		image: PluginFileSource,
		outcome: Schema.Literal("success"),
	}),
	strictStruct({ ...captureResultFields, reason: Message, outcome: Schema.Literal("failure") }),
]);

export type PluginBridgeCaptureResult = Schema.Schema.Type<typeof PluginBridgeCaptureResult>;

export const PluginBridgeOpenDrawer = strictStruct({ type: Schema.Literal("open-drawer") });

export type PluginBridgeOpenDrawer = Schema.Schema.Type<typeof PluginBridgeOpenDrawer>;

export const PluginBridgeKernelShortcut = strictStruct({
	shortcut: KernelShortcut,
	type: Schema.Literal("kernel-shortcut"),
});

export type PluginBridgeKernelShortcut = Schema.Schema.Type<typeof PluginBridgeKernelShortcut>;

export const PluginBridgePageShortcuts = strictStruct({
	type: Schema.Literal("page-shortcuts"),
	shortcuts: Schema.Array(Schema.String).pipe(Schema.check(Schema.isMaxLength(MAX_PAGE_SHORTCUTS))),
});

export type PluginBridgePageShortcuts = Schema.Schema.Type<typeof PluginBridgePageShortcuts>;

export const PluginBridgePageShortcutPress = strictStruct({
	shortcut: Schema.String,
	type: Schema.Literal("page-shortcut-press"),
});

export type PluginBridgePageShortcutPress = Schema.Schema.Type<
	typeof PluginBridgePageShortcutPress
>;

export const PluginBridgeNavigate = strictStruct({
	target: PluginNavigationTarget,
	type: Schema.Literal("navigate"),
	mode: Schema.Literals(["push", "replace"]),
});

export type PluginBridgeNavigate = Schema.Schema.Type<typeof PluginBridgeNavigate>;

export const PluginPageSearchUpdate = Schema.Record(Schema.String, Schema.NullOr(Schema.String));

export type PluginPageSearchUpdate = Schema.Schema.Type<typeof PluginPageSearchUpdate>;

export const PluginBridgePageSearch = strictStruct({
	update: PluginPageSearchUpdate,
	type: Schema.Literal("page-search"),
	mode: Schema.Literals(["push", "replace"]),
});

export type PluginBridgePageSearch = Schema.Schema.Type<typeof PluginBridgePageSearch>;

export const PickEntityRequest = strictStruct({
	schema: EntitySchemaReference,
	initialQuery: Schema.optional(Schema.String),
	library: Schema.optional(ProviderLibraryMembership),
	/** Chooses only among the person's own items of the schema, under this title. */
	own: Schema.optional(strictStruct({ title: Message, excluding: Schema.Array(EntityId) })),
});

export type PickEntityRequest = Schema.Schema.Type<typeof PickEntityRequest>;

export const PluginBridgePickEntityScreen = strictStruct({
	...PickEntityRequest.fields,
	requestId: Schema.String,
	type: Schema.Literal("pick-entity-screen"),
});

export type PluginBridgePickEntityScreen = Schema.Schema.Type<typeof PluginBridgePickEntityScreen>;

export const PickEntityOutcome = Schema.Union([
	strictStruct({ kind: Schema.Literal("selected"), entityIds: Schema.Array(EntityId) }),
	strictStruct({ kind: Schema.Literal("cancelled") }),
	strictStruct({ kind: Schema.Literal("create-requested") }),
]);

export type PickEntityOutcome = Schema.Schema.Type<typeof PickEntityOutcome>;

export const PluginBridgePickEntityScreenCancel = strictStruct({
	requestId: Schema.String,
	type: Schema.Literal("pick-entity-screen-cancel"),
});

export type PluginBridgePickEntityScreenCancel = Schema.Schema.Type<
	typeof PluginBridgePickEntityScreenCancel
>;

const hostScreenResult = <Type extends string, Outcome extends Schema.Top>(
	type: Type,
	outcome: Outcome,
) => {
	const fields = { requestId: Schema.String, type: Schema.Literal(type) };
	return Schema.Union([
		strictStruct({ ...fields, value: outcome, outcome: Schema.Literal("success") }),
		strictStruct({
			...fields,
			reason: RyotClientPlainErrorReason,
			outcome: Schema.Literal("failure"),
		}),
	]);
};

export const PluginBridgePickEntityScreenResult = hostScreenResult(
	"pick-entity-screen-result",
	PickEntityOutcome,
);

export type PluginBridgePickEntityScreenResult = Schema.Schema.Type<
	typeof PluginBridgePickEntityScreenResult
>;

export const EditCollectionRequest = strictStruct({ collectionId: Schema.optional(EntityId) });

export type EditCollectionRequest = Schema.Schema.Type<typeof EditCollectionRequest>;

export const PluginBridgeEditCollectionScreen = strictStruct({
	...EditCollectionRequest.fields,
	requestId: Schema.String,
	type: Schema.Literal("edit-collection-screen"),
});

export type PluginBridgeEditCollectionScreen = Schema.Schema.Type<
	typeof PluginBridgeEditCollectionScreen
>;

export const EditCollectionOutcome = Schema.Union([
	strictStruct({ collectionId: EntityId, kind: Schema.Literal("saved") }),
	strictStruct({ kind: Schema.Literal("deleted") }),
	strictStruct({ kind: Schema.Literal("cancelled") }),
]);

export type EditCollectionOutcome = Schema.Schema.Type<typeof EditCollectionOutcome>;

export const PluginBridgeEditCollectionScreenCancel = strictStruct({
	requestId: Schema.String,
	type: Schema.Literal("edit-collection-screen-cancel"),
});

export type PluginBridgeEditCollectionScreenCancel = Schema.Schema.Type<
	typeof PluginBridgeEditCollectionScreenCancel
>;

export const PluginBridgeEditCollectionScreenResult = hostScreenResult(
	"edit-collection-screen-result",
	EditCollectionOutcome,
);

export type PluginBridgeEditCollectionScreenResult = Schema.Schema.Type<
	typeof PluginBridgeEditCollectionScreenResult
>;

export const AddToCollectionRequest = strictStruct({
	entityId: EntityId,
	collectionId: Schema.optional(EntityId),
});

export type AddToCollectionRequest = Schema.Schema.Type<typeof AddToCollectionRequest>;

export const PluginBridgeAddToCollectionScreen = strictStruct({
	...AddToCollectionRequest.fields,
	requestId: Schema.String,
	type: Schema.Literal("add-to-collection-screen"),
});

export type PluginBridgeAddToCollectionScreen = Schema.Schema.Type<
	typeof PluginBridgeAddToCollectionScreen
>;

export const AddToCollectionOutcome = Schema.Union([
	strictStruct({ kind: Schema.Literal("saved") }),
	strictStruct({ kind: Schema.Literal("removed") }),
	strictStruct({ kind: Schema.Literal("cancelled") }),
]);

export type AddToCollectionOutcome = Schema.Schema.Type<typeof AddToCollectionOutcome>;

export const PluginBridgeAddToCollectionScreenCancel = strictStruct({
	requestId: Schema.String,
	type: Schema.Literal("add-to-collection-screen-cancel"),
});

export type PluginBridgeAddToCollectionScreenCancel = Schema.Schema.Type<
	typeof PluginBridgeAddToCollectionScreenCancel
>;

export const PluginBridgeAddToCollectionScreenResult = hostScreenResult(
	"add-to-collection-screen-result",
	AddToCollectionOutcome,
);

export type PluginBridgeAddToCollectionScreenResult = Schema.Schema.Type<
	typeof PluginBridgeAddToCollectionScreenResult
>;

export const ManageRemindersRequest = strictStruct({
	entityId: EntityId,
	parentEntityId: Schema.optional(EntityId),
});

export type ManageRemindersRequest = Schema.Schema.Type<typeof ManageRemindersRequest>;

export const PluginBridgeManageRemindersScreen = strictStruct({
	...ManageRemindersRequest.fields,
	requestId: Schema.String,
	type: Schema.Literal("manage-reminders-screen"),
});

export type PluginBridgeManageRemindersScreen = Schema.Schema.Type<
	typeof PluginBridgeManageRemindersScreen
>;

export const ManageRemindersOutcome = Schema.Union([
	strictStruct({ kind: Schema.Literal("changed") }),
	strictStruct({ kind: Schema.Literal("cancelled") }),
]);

export type ManageRemindersOutcome = Schema.Schema.Type<typeof ManageRemindersOutcome>;

export const PluginBridgeManageRemindersScreenCancel = strictStruct({
	requestId: Schema.String,
	type: Schema.Literal("manage-reminders-screen-cancel"),
});

export type PluginBridgeManageRemindersScreenCancel = Schema.Schema.Type<
	typeof PluginBridgeManageRemindersScreenCancel
>;

export const PluginBridgeManageRemindersScreenResult = hostScreenResult(
	"manage-reminders-screen-result",
	ManageRemindersOutcome,
);

export type PluginBridgeManageRemindersScreenResult = Schema.Schema.Type<
	typeof PluginBridgeManageRemindersScreenResult
>;

export const ReportEntityRequest = strictStruct({ entityId: EntityId });

export type ReportEntityRequest = Schema.Schema.Type<typeof ReportEntityRequest>;

export const PluginBridgeReportEntityScreen = strictStruct({
	...ReportEntityRequest.fields,
	requestId: Schema.String,
	type: Schema.Literal("report-entity-screen"),
});

export type PluginBridgeReportEntityScreen = Schema.Schema.Type<
	typeof PluginBridgeReportEntityScreen
>;

export const ReportEntityOutcome = Schema.Union([
	strictStruct({ hidden: Schema.Boolean, kind: Schema.Literal("submitted") }),
	strictStruct({ kind: Schema.Literal("cancelled") }),
]);

export type ReportEntityOutcome = Schema.Schema.Type<typeof ReportEntityOutcome>;

export const PluginBridgeReportEntityScreenCancel = strictStruct({
	requestId: Schema.String,
	type: Schema.Literal("report-entity-screen-cancel"),
});

export type PluginBridgeReportEntityScreenCancel = Schema.Schema.Type<
	typeof PluginBridgeReportEntityScreenCancel
>;

export const PluginBridgeReportEntityScreenResult = hostScreenResult(
	"report-entity-screen-result",
	ReportEntityOutcome,
);

export type PluginBridgeReportEntityScreenResult = Schema.Schema.Type<
	typeof PluginBridgeReportEntityScreenResult
>;

export const ShareRequest = strictStruct({ target: ShareTarget });

export type ShareRequest = Schema.Schema.Type<typeof ShareRequest>;

export const PluginBridgeShareScreen = strictStruct({
	...ShareRequest.fields,
	requestId: Schema.String,
	type: Schema.Literal("share-screen"),
});

export type PluginBridgeShareScreen = Schema.Schema.Type<typeof PluginBridgeShareScreen>;

export const ShareOutcome = strictStruct({ kind: Schema.Literals(["shared", "cancelled"]) });

export type ShareOutcome = Schema.Schema.Type<typeof ShareOutcome>;

export const PluginBridgeShareScreenCancel = strictStruct({
	requestId: Schema.String,
	type: Schema.Literal("share-screen-cancel"),
});

export type PluginBridgeShareScreenCancel = Schema.Schema.Type<
	typeof PluginBridgeShareScreenCancel
>;

export const PluginBridgeShareScreenResult = hostScreenResult("share-screen-result", ShareOutcome);

export type PluginBridgeShareScreenResult = Schema.Schema.Type<
	typeof PluginBridgeShareScreenResult
>;

export const ManageCollectionReviewsRequest = strictStruct({ collectionId: EntityId });

export type ManageCollectionReviewsRequest = Schema.Schema.Type<
	typeof ManageCollectionReviewsRequest
>;

export const PluginBridgeManageCollectionReviewsScreen = strictStruct({
	...ManageCollectionReviewsRequest.fields,
	requestId: Schema.String,
	type: Schema.Literal("manage-collection-reviews-screen"),
});

export type PluginBridgeManageCollectionReviewsScreen = Schema.Schema.Type<
	typeof PluginBridgeManageCollectionReviewsScreen
>;

export const ManageCollectionReviewsOutcome = Schema.Union([
	strictStruct({ kind: Schema.Literal("changed") }),
	strictStruct({ kind: Schema.Literal("cancelled") }),
]);

export type ManageCollectionReviewsOutcome = Schema.Schema.Type<
	typeof ManageCollectionReviewsOutcome
>;

export const PluginBridgeManageCollectionReviewsScreenCancel = strictStruct({
	requestId: Schema.String,
	type: Schema.Literal("manage-collection-reviews-screen-cancel"),
});

export type PluginBridgeManageCollectionReviewsScreenCancel = Schema.Schema.Type<
	typeof PluginBridgeManageCollectionReviewsScreenCancel
>;

export const PluginBridgeManageCollectionReviewsScreenResult = hostScreenResult(
	"manage-collection-reviews-screen-result",
	ManageCollectionReviewsOutcome,
);

export type PluginBridgeManageCollectionReviewsScreenResult = Schema.Schema.Type<
	typeof PluginBridgeManageCollectionReviewsScreenResult
>;

const AddCollectionMembersRequest = strictStruct({
	kind: Schema.Literal("add"),
	entityIds: Schema.NonEmptyArray(EntityId),
});

const FillCollectionRequest = strictStruct({
	collectionId: EntityId,
	kind: Schema.Literal("fill"),
});

const RemoveCollectionMembersRequest = strictStruct({
	collectionId: EntityId,
	kind: Schema.Literal("remove"),
	entityIds: Schema.NonEmptyArray(EntityId),
});

export const ChangeCollectionMembersRequest = Schema.Union([
	AddCollectionMembersRequest,
	FillCollectionRequest,
	RemoveCollectionMembersRequest,
]);

export type ChangeCollectionMembersRequest = Schema.Schema.Type<
	typeof ChangeCollectionMembersRequest
>;

const changeCollectionMembersScreenFields = {
	requestId: Schema.String,
	type: Schema.Literal("change-collection-members-screen"),
};

export const PluginBridgeChangeCollectionMembersScreen = Schema.Union([
	strictStruct({ ...AddCollectionMembersRequest.fields, ...changeCollectionMembersScreenFields }),
	strictStruct({ ...FillCollectionRequest.fields, ...changeCollectionMembersScreenFields }),
	strictStruct({
		...RemoveCollectionMembersRequest.fields,
		...changeCollectionMembersScreenFields,
	}),
]);

export type PluginBridgeChangeCollectionMembersScreen = Schema.Schema.Type<
	typeof PluginBridgeChangeCollectionMembersScreen
>;

export const ChangeCollectionMembersOutcome = Schema.Union([
	strictStruct({ kind: Schema.Literal("changed") }),
	strictStruct({ kind: Schema.Literal("cancelled") }),
]);

export type ChangeCollectionMembersOutcome = Schema.Schema.Type<
	typeof ChangeCollectionMembersOutcome
>;

export const PluginBridgeChangeCollectionMembersScreenCancel = strictStruct({
	requestId: Schema.String,
	type: Schema.Literal("change-collection-members-screen-cancel"),
});

export type PluginBridgeChangeCollectionMembersScreenCancel = Schema.Schema.Type<
	typeof PluginBridgeChangeCollectionMembersScreenCancel
>;

export const PluginBridgeChangeCollectionMembersScreenResult = hostScreenResult(
	"change-collection-members-screen-result",
	ChangeCollectionMembersOutcome,
);

export type PluginBridgeChangeCollectionMembersScreenResult = Schema.Schema.Type<
	typeof PluginBridgeChangeCollectionMembersScreenResult
>;

export const PluginBridgePageRefresh = strictStruct({ type: Schema.Literal("page-refresh") });

export type PluginBridgePageRefresh = Schema.Schema.Type<typeof PluginBridgePageRefresh>;

export const PluginBridgeScreenState = strictStruct({
	index: Schema.Int,
	key: Schema.String,
	hasPreviousScreen: Schema.Boolean,
	type: Schema.Literal("screen-state"),
});

export type PluginBridgeScreenState = Schema.Schema.Type<typeof PluginBridgeScreenState>;

export const PLUGIN_HEADER_TITLE_MAX = 120;

/**
 * Display text: a message from a namespace the document receives catalogs for, rendered by the
 * host, or user-authored text such as an item name.
 */
export const PluginHeaderContent = strictStruct({
	title: Schema.Union([
		Message,
		Schema.NonEmptyString.pipe(Schema.check(Schema.isMaxLength(PLUGIN_HEADER_TITLE_MAX))),
	]),
});

export type PluginHeaderContent = Schema.Schema.Type<typeof PluginHeaderContent>;

export const PluginBridgeHeader = strictStruct({
	index: Schema.Int,
	key: Schema.String,
	type: Schema.Literal("header"),
	header: Schema.NullOr(PluginHeaderContent),
});

export type PluginBridgeHeader = Schema.Schema.Type<typeof PluginBridgeHeader>;

/**
 * Where an inline frame sits in the window. The host sends it while an open overlay lends the frame
 * the whole window, so the content keeps its place behind the overlay. Everything outside the
 * visible band is scrolled out of view in the host page.
 */
export const PluginBridgeInlineBox = strictStruct({
	top: Schema.Finite,
	left: Schema.Finite,
	width: Schema.Finite,
	height: Schema.Finite,
	visibleTop: Schema.Finite,
	visibleBottom: Schema.Finite,
});

export type PluginBridgeInlineBox = Schema.Schema.Type<typeof PluginBridgeInlineBox>;

export const PluginBridgeViewport = strictStruct({
	type: Schema.Literal("viewport"),
	safeAreaTop: pluginSafeAreaInset,
	safeAreaBottom: pluginSafeAreaInset,
	inlineBox: Schema.optional(PluginBridgeInlineBox),
});

export type PluginBridgeViewport = Schema.Schema.Type<typeof PluginBridgeViewport>;

export const PluginBridgeTheme = strictStruct({
	mode: PluginThemeMode,
	type: Schema.Literal("theme"),
});

export type PluginBridgeTheme = Schema.Schema.Type<typeof PluginBridgeTheme>;

export const PluginBridgeLocale = strictStruct({
	...pluginBridgeLocaleFields,
	type: Schema.Literal("locale"),
});

export type PluginBridgeLocale = Schema.Schema.Type<typeof PluginBridgeLocale>;

export const PluginBridgeLifecycleClose = strictStruct({
	type: Schema.Literal("lifecycle-close"),
	reason: Schema.Literals(["disposed", "failed"]),
});

export type PluginBridgeLifecycleClose = Schema.Schema.Type<typeof PluginBridgeLifecycleClose>;
