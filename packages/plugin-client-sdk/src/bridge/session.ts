import type { ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import type { CommitConflictCode } from "@ryot-io/contract/modules/changes/change-set";
import type { EntityEditorSaveRequest } from "@ryot-io/contract/modules/entities/editor";
import { MAX_INTEREST_ENTITY_IDS } from "@ryot-io/contract/modules/live-updates/messages";
import {
	EntitySchemaReference,
	SavedViewReference,
} from "@ryot-io/contract/modules/plugins/references";
import type {
	PluginDescribeRequest,
	PluginExecutionRequest,
} from "@ryot-io/contract/modules/ryotql/request";
import { EntityId, type PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import type { DisplayText, Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	type AddToCollectionRequest,
	type ChangeCollectionMembersRequest,
	CLIENT_BRIDGE_MAX_PENDING_REQUESTS,
	type ClientCompositionMetadata,
	type ClientPageContext,
	type EditCollectionRequest,
	type EntityWatch,
	type KernelShortcut,
	PLUGIN_HEADER_TITLE_MAX,
	type PluginBridgeAccountRequest,
	type PluginBridgeAddToCollectionScreen,
	type PluginBridgeAddToCollectionScreenCancel,
	type PluginBridgeAssetCancel,
	type PluginBridgeAssetRequest,
	type PluginBridgeBackgroundOperationRequest,
	type PluginBridgeBackgroundOperationSettled,
	type PluginBridgeCalendarSourceVisibilityRequest,
	type PluginBridgeCaptureResult,
	type PluginBridgeChangeCollectionMembersScreen,
	type PluginBridgeChangeCollectionMembersScreenCancel,
	type PluginBridgeCollectionRequest,
	type PluginBridgeContentHeight,
	type PluginBridgeDeviceStorageRequest,
	type PluginBridgeDismissOverlayResult,
	type PluginBridgeEditCollectionScreen,
	type PluginBridgeEditCollectionScreenCancel,
	type PluginBridgeEnrichmentRequest,
	type PluginBridgeEntitySaveRequest,
	type PluginBridgeHeader,
	PluginBridgeHostMessage,
	type PluginBridgeInit,
	type PluginBridgeKernelShortcut,
	type PluginBridgeLocation,
	type PluginBridgeManageCollectionReviewsScreen,
	type PluginBridgeManageCollectionReviewsScreenCancel,
	type PluginBridgeManageRemindersScreen,
	type PluginBridgeManageRemindersScreenCancel,
	type PluginBridgeNavigate,
	type PluginBridgeNavigateBack,
	type PluginBridgeOpenDrawer,
	type PluginBridgeOperationRequest,
	type PluginBridgeOverlayState,
	type PluginBridgePageSearch,
	type PluginBridgePageShortcuts,
	type PluginBridgePickEntityScreen,
	type PluginBridgePickEntityScreenCancel,
	type PluginBridgeReady,
	type PluginBridgeReportEntityScreen,
	type PluginBridgeReportEntityScreenCancel,
	type PluginBridgeRyotQLCancel,
	type PluginBridgeRyotQLRequest,
	type PluginBridgeScreenState,
	type PluginBridgeShareScreen,
	type PluginBridgeShareScreenCancel,
	type PluginBridgeUploadRequest,
	type PluginBridgeUserSettingsRequest,
	type PluginCalendarSourceVisibilityRequest,
	type PluginDeviceRequest,
	type PluginEnrichmentRequest,
	type PluginIosLiveActivityRequest,
	type PluginThemeSnapshot,
	type PluginUploadRequest,
	type RyotClientErrorReason,
	type RyotClientPlainErrorReason,
	type ShareRequest,
} from "@ryot-io/plugin-client-contract";
import { createListeners } from "@ryot-io/ts-utils/listeners";
import { Effect, Match, Result, Schema } from "effect";

import type {
	BackgroundOperationAdapterRequest,
	CollectionAdapterRequest,
	DeviceStorageAdapterRequest,
	EntityUpdate,
	OperationAdapterRequest,
	RyotManageCollectionReviewsRequest,
	RyotManageRemindersRequest,
	RyotPageSearchUpdate,
	RyotPickEntityRequest,
	RyotReportEntityRequest,
} from "../client/adapter";
import { createRyotClient } from "../client/client";
import { ChangesConflict, OperationRejected, RyotClientError } from "../client/errors";
import type { RyotNavigationTarget } from "../client/navigation-target";
import { createPluginLocaleStore } from "../i18n/locale-store";
import type { PluginNavigationController, PluginNavigationSnapshot } from "../navigation/store";
import { type RenderCapture, renderVisibleViewport } from "./capture";
import { decodeFromHost, isUnknownHostMessage } from "./receive";

type PluginRuntimeState = "ready" | "active" | "failed" | "closing" | "disposed";

type PluginDocumentRoot = { readonly setAttribute: (name: string, value: string) => void };

type PendingCall = {
	readonly type: RequestType;
	readonly complete: (result: Effect.Effect<unknown, RyotClientError>) => void;
};

type RequestType =
	| "asset"
	| "device"
	| "ryotql"
	| "upload"
	| "account"
	| "operation"
	| "collection"
	| "enrichment"
	| "share-screen"
	| "external-link"
	| "user-settings"
	| "device-storage"
	| "ios-live-activity"
	| "entity-editor-save"
	| "pick-entity-screen"
	| "background-operation"
	| "report-entity-screen"
	| "edit-collection-screen"
	| "manage-reminders-screen"
	| "add-to-collection-screen"
	| "calendar-source-visibility"
	| "manage-collection-reviews-screen"
	| "change-collection-members-screen";

const decodeHostMessage = decodeFromHost(PluginBridgeHostMessage);
const noOverlayToDismiss = () => false;

const normalizeHeaderTitle = (title: DisplayText) => {
	if (typeof title !== "string") {
		return title;
	}
	const trimmed = title.trim();
	if (trimmed.length === 0) {
		return null;
	}
	return trimmed.length > PLUGIN_HEADER_TITLE_MAX
		? trimmed.slice(0, PLUGIN_HEADER_TITLE_MAX)
		: trimmed;
};

type PluginCodeContributor = Extract<
	ClientPageContext["contributors"][number],
	{ readonly kind: "plugin" }
>;

export const createPluginRuntime = (
	port: MessagePort,
	init: PluginBridgeInit,
	metadata: ClientCompositionMetadata,
	root: PluginDocumentRoot,
	navigationStore: PluginNavigationController,
	onActive?: () => void,
	onTerminal?: () => void,
	onDocument?: (documentKey: string, page: undefined | ClientPageContext) => void,
	renderCapture: RenderCapture = renderVisibleViewport,
) => {
	let hasLocation = false;
	let contributors = init.page?.contributors ?? [];
	const pluginContributors = () =>
		contributors.filter(
			(contributor): contributor is PluginCodeContributor => contributor.kind === "plugin",
		);
	let theme: PluginThemeSnapshot = { resolvedMode: init.mode };
	const locale = createPluginLocaleStore(init, root);
	let nextRequestId = 0;
	let state: PluginRuntimeState = "ready";
	let terminalReason: undefined | RyotClientErrorReason;
	let dismissOverlay = noOverlayToDismiss;
	let overlayCount = 0;
	let contentHeight: number | undefined;
	let postedContentHeight: number | undefined;
	const publishContentHeight = () => {
		if (
			state === "active" &&
			contentHeight !== undefined &&
			contentHeight !== postedContentHeight &&
			post({ height: contentHeight, type: "content-height" } satisfies PluginBridgeContentHeight)
		) {
			postedContentHeight = contentHeight;
		}
	};
	const flushHandlers = new Set<() => Effect.Effect<void, RyotClientError>>();
	const listeners = new AbortController();
	const navigation = {
		views: navigationStore.views,
		subscribe: navigationStore.subscribe,
		getSnapshot: navigationStore.getSnapshot,
		completeTransition: navigationStore.completeTransition,
		back: () => post({ type: "navigate-back" } satisfies PluginBridgeNavigateBack),
		openDrawer: () => post({ type: "open-drawer" } satisfies PluginBridgeOpenDrawer),
		publishContentHeight: (height: number) => {
			contentHeight = height;
			publishContentHeight();
		},
		publishTitle: (title: null | DisplayText) => {
			const entry = navigationStore.getSnapshot().entry;
			if (entry === undefined) {
				return;
			}
			const published = title === null ? null : normalizeHeaderTitle(title);
			post({
				key: entry.key,
				type: "header",
				index: entry.index,
				header: published === null ? null : { title: published },
			} satisfies PluginBridgeHeader);
		},
		registerShortcut: (shortcut: string, press: () => void) => {
			const handlers = pageShortcuts.get(shortcut) ?? new Set<() => void>();
			if (!pageShortcuts.has(shortcut)) {
				pageShortcuts.set(shortcut, handlers);
				handlers.add(press);
				publishPageShortcuts();
			} else {
				handlers.add(press);
			}
			return () => {
				if (!handlers.delete(press) || handlers.size > 0) {
					return;
				}
				pageShortcuts.delete(shortcut);
				publishPageShortcuts();
			};
		},
	};
	const pageShortcuts = new Map<string, Set<() => void>>();
	const publishPageShortcuts = () => {
		if (state === "active") {
			post({
				type: "page-shortcuts",
				shortcuts: [...pageShortcuts.keys()].sort(),
			} satisfies PluginBridgePageShortcuts);
		}
	};
	const applyThemeMode = (mode: PluginThemeSnapshot["resolvedMode"]) =>
		root.setAttribute("data-theme", mode);
	const themeListeners = createListeners();
	const backgroundListeners = createListeners<[PluginBridgeBackgroundOperationSettled]>();
	const pending = new Map<string, PendingCall>();
	const interestOwners = new Set<{
		interest: EntityWatch;
		onUpdate: (update: EntityUpdate) => void;
	}>();
	let postedInterest = JSON.stringify({ visible: [], foreground: [] });
	const publishInterest = () => {
		const roots = new Set([...interestOwners].flatMap(({ interest }) => interest.foreground));
		const foreground = [...roots].sort().slice(0, MAX_INTEREST_ENTITY_IDS);
		const visible = [...new Set([...interestOwners].flatMap(({ interest }) => interest.visible))]
			.filter((id) => !roots.has(id))
			.sort()
			.slice(0, MAX_INTEREST_ENTITY_IDS - foreground.length);
		const serialized = JSON.stringify({ visible, foreground });
		if (serialized === postedInterest) {
			return;
		}
		if (!post({ visible, foreground, type: "entity-watches" })) {
			throw new RyotClientError({ reason: terminalReason ?? "transport" });
		}
		postedInterest = serialized;
	};

	const activate = () => {
		if (state === "ready" && hasLocation) {
			state = "active";
			onActive?.();
		}
	};

	const rejectPending = (reason: RyotClientErrorReason) => {
		const pendingCalls = [...pending.values()];
		pending.clear();
		for (const call of pendingCalls) {
			call.complete(Effect.fail(new RyotClientError({ reason: reason })));
		}
	};
	const resetDocument = () => {
		flushHandlers.clear();
		post({ enabled: false, type: "persistence-state" });
		rejectPending("disposed");
		pageShortcuts.clear();
		publishPageShortcuts();
		overlayCount = 0;
		post({ count: 0, type: "overlay-state" } satisfies PluginBridgeOverlayState);
		interestOwners.clear();
		publishInterest();
		navigation.publishTitle(null);
	};

	const finish = (next: "failed" | "disposed", reason: RyotClientErrorReason, notify: boolean) => {
		if (state === "failed" || state === "disposed" || state === "closing") {
			return;
		}
		state = "closing";
		terminalReason = reason;
		flushHandlers.clear();
		rejectPending(reason);
		themeListeners.clear();
		locale.clear();
		backgroundListeners.clear();
		interestOwners.clear();
		hasLocation = false;
		navigationStore.clear();
		if (notify) {
			try {
				port.postMessage({ reason: next, type: "lifecycle-close" });
			} catch {
				// The transport is already unavailable.
			}
		}
		listeners.abort();
		try {
			port.close();
		} catch {
			// The transport is already unavailable.
		}
		state = next;
		onTerminal?.();
	};

	const post = (message: unknown) => {
		try {
			port.postMessage(message);
			return true;
		} catch {
			finish("failed", "transport", false);
			return false;
		}
	};

	const admit = (requestId: string, call: PendingCall) => {
		if (pending.size >= CLIENT_BRIDGE_MAX_PENDING_REQUESTS) {
			finish("failed", "protocol", true);
			call.complete(Effect.fail(new RyotClientError({ reason: "protocol" })));
			return false;
		}
		pending.set(requestId, call);
		return true;
	};

	const sendRequest = (
		type: RequestType,
		message: (requestId: string) => unknown,
		cancel?: (requestId: string) => unknown,
	): Effect.Effect<unknown, RyotClientError> =>
		Effect.callback<unknown, RyotClientError>((complete) => {
			if (state !== "active") {
				complete(Effect.fail(new RyotClientError({ reason: terminalReason ?? "transport" })));
				return Effect.void;
			}
			const requestId = `${type}-${++nextRequestId}`;
			if (!admit(requestId, { type, complete })) {
				return Effect.void;
			}
			post(message(requestId));
			return Effect.sync(() => {
				if (pending.delete(requestId) && cancel && state === "active") {
					post(cancel(requestId));
				}
			});
		});

	const query = (request: PluginExecutionRequest) =>
		sendRequest(
			"ryotql",
			(requestId) =>
				({
					request,
					requestId,
					action: "execute",
					type: "ryotql-request",
				}) satisfies PluginBridgeRyotQLRequest,
			(requestId) => ({ requestId, type: "ryotql-cancel" }) satisfies PluginBridgeRyotQLCancel,
		);

	const describe = (request: PluginDescribeRequest) =>
		sendRequest(
			"ryotql",
			(requestId) =>
				({
					request,
					requestId,
					action: "describe",
					type: "ryotql-request",
				}) satisfies PluginBridgeRyotQLRequest,
			(requestId) => ({ requestId, type: "ryotql-cancel" }) satisfies PluginBridgeRyotQLCancel,
		);

	const resolveAssets = (requested: readonly ManagedAssetLocator[]) =>
		sendRequest(
			"asset",
			(requestId) =>
				({
					requestId,
					type: "asset-request",
					assets: [...requested],
				}) satisfies PluginBridgeAssetRequest,
			(requestId) => ({ requestId, type: "asset-cancel" }) satisfies PluginBridgeAssetCancel,
		);

	const invokeOperation = (operation: OperationAdapterRequest) =>
		sendRequest(
			"operation",
			(requestId) =>
				({
					requestId,
					input: operation.input,
					type: "operation-request",
					operationSlug: operation.slug,
					packageId: PluginPackageId.make(operation.packageId),
					...(operation.idempotencyKey === undefined
						? {}
						: { idempotencyKey: operation.idempotencyKey }),
					...(operation.submittedAt === undefined ? {} : { submittedAt: operation.submittedAt }),
				}) satisfies PluginBridgeOperationRequest,
		);

	const submitBackground = (submission: BackgroundOperationAdapterRequest) =>
		sendRequest(
			"background-operation",
			(requestId) =>
				({
					requestId,
					input: submission.input,
					label: submission.label,
					operationSlug: submission.slug,
					submittedAt: submission.submittedAt,
					type: "background-operation-request",
					idempotencyKey: submission.idempotencyKey,
					packageId: PluginPackageId.make(submission.packageId),
				}) satisfies PluginBridgeBackgroundOperationRequest,
		);

	const mutateCollection = (collection: CollectionAdapterRequest) =>
		sendRequest(
			"collection",
			(requestId) =>
				({
					...collection,
					requestId,
					type: "collection-request",
				}) satisfies PluginBridgeCollectionRequest,
		);

	const setCalendarSourceVisibility = (request: PluginCalendarSourceVisibilityRequest) =>
		sendRequest(
			"calendar-source-visibility",
			(requestId) =>
				({
					...request,
					requestId,
					type: "calendar-source-visibility-request",
				}) satisfies PluginBridgeCalendarSourceVisibilityRequest,
		);

	const whenPluginContributor = <A, E, R>(
		pluginId: PluginId,
		send: () => Effect.Effect<A, E, R>,
	) =>
		pluginContributors().some((contributor) => contributor.pluginId === pluginId)
			? send()
			: Effect.fail(new RyotClientError({ reason: "invalid-request" }));

	const saveEntity = (request: EntityEditorSaveRequest) => {
		const owner = request.submission.entitySchema.owner;
		return owner.kind !== "plugin"
			? Effect.fail(new RyotClientError({ reason: "invalid-request" }))
			: whenPluginContributor(owner.pluginId, () =>
					sendRequest(
						"entity-editor-save",
						(requestId) =>
							({
								...request,
								requestId,
								type: "entity-editor-save-request",
							}) satisfies PluginBridgeEntitySaveRequest,
					),
				);
	};

	const accessDeviceStorage = (entry: DeviceStorageAdapterRequest) =>
		whenPluginContributor(entry.pluginId, () =>
			sendRequest(
				"device-storage",
				(requestId) =>
					({
						...entry,
						requestId,
						type: "device-storage-request",
					}) satisfies PluginBridgeDeviceStorageRequest,
			),
		);

	const readUserSettings = (pluginId: PluginId) =>
		whenPluginContributor(pluginId, () =>
			sendRequest(
				"user-settings",
				(requestId) =>
					({
						pluginId,
						requestId,
						type: "user-settings-request",
					}) satisfies PluginBridgeUserSettingsRequest,
			),
		);
	const readAccount = () =>
		sendRequest(
			"account",
			(requestId) => ({ requestId, type: "account-request" }) satisfies PluginBridgeAccountRequest,
		);

	const requestEnrichment = (request: PluginEnrichmentRequest) =>
		whenPluginContributor(request.pluginId, () =>
			sendRequest(
				"enrichment",
				(requestId) =>
					({
						...request,
						requestId,
						type: "enrichment-request",
					}) satisfies PluginBridgeEnrichmentRequest,
			),
		);

	const upload = (request: PluginUploadRequest) =>
		sendRequest(
			"upload",
			(requestId) =>
				({ ...request, requestId, type: "upload-request" }) satisfies PluginBridgeUploadRequest,
		);
	const settle = (
		type: RequestType,
		requestId: string,
		outcome:
			| { readonly value: unknown; readonly outcome: "success" }
			| { readonly outcome: "failure"; readonly reason: RyotClientPlainErrorReason }
			| {
					readonly message: Message;
					readonly outcome: "failure";
					readonly reason: "operation-rejected";
			  }
			| {
					readonly outcome: "failure";
					readonly reason: "changes-conflict";
					readonly conflict: CommitConflictCode;
			  },
	) => {
		const call = pending.get(requestId);
		if (call?.type !== type || !pending.delete(requestId)) {
			return;
		}
		if (outcome.outcome === "success") {
			call.complete(Effect.succeed(outcome.value));
		} else if (outcome.reason === "operation-rejected") {
			call.complete(Effect.fail(new OperationRejected({ rejection: outcome.message })));
		} else if (outcome.reason === "changes-conflict") {
			call.complete(Effect.fail(new ChangesConflict({ conflict: outcome.conflict })));
		} else {
			call.complete(Effect.fail(new RyotClientError({ reason: outcome.reason })));
		}
	};

	const navigate = (mode: "push" | "replace", to: RyotNavigationTarget) => {
		if (state !== "active") {
			throw new RyotClientError({ reason: terminalReason ?? "transport" });
		}
		const target = Match.value(to).pipe(
			Match.when({ kind: "plugin-preferences" }, ({ packageId }) => ({
				kind: "plugin-preferences" as const,
				packageId: PluginPackageId.make(packageId),
			})),
			Match.when({ kind: "plugin-route" }, ({ path, search, packageId }) => ({
				path,
				kind: "plugin-route" as const,
				packageId: PluginPackageId.make(packageId),
				search: search === undefined ? "" : new URLSearchParams(search).toString(),
			})),
			Match.when({ kind: "entity" }, ({ entityId }) => ({
				kind: "entity" as const,
				entityId: EntityId.make(entityId),
			})),
			Match.when({ kind: "saved-view" }, ({ reference }) => ({
				kind: "saved-view" as const,
				reference: Result.getOrThrowWith(
					Schema.decodeResult(SavedViewReference)(reference),
					() => new RyotClientError({ reason: "invalid-request" }),
				),
			})),
			Match.when({ kind: "kernel-page" }, ({ page }) => ({ page, kind: "kernel-page" as const })),
			Match.exhaustive,
		);
		if (!post({ mode, target, type: "navigate" } satisfies PluginBridgeNavigate)) {
			throw new RyotClientError({ reason: terminalReason ?? "transport" });
		}
	};
	const navigatePageSearch = (mode: "push" | "replace", update: RyotPageSearchUpdate) => {
		if (state !== "active") {
			throw new RyotClientError({ reason: terminalReason ?? "transport" });
		}
		if (!post({ mode, update, type: "page-search" } satisfies PluginBridgePageSearch)) {
			throw new RyotClientError({ reason: terminalReason ?? "transport" });
		}
	};
	const pickEntity = (request: RyotPickEntityRequest) =>
		Schema.decodeEffect(EntitySchemaReference)(request.schema).pipe(
			Effect.mapError(() => new RyotClientError({ reason: "invalid-request" })),
			Effect.flatMap((schema) =>
				sendRequest(
					"pick-entity-screen",
					(requestId) =>
						({
							...request,
							schema,
							requestId,
							type: "pick-entity-screen",
						}) satisfies PluginBridgePickEntityScreen,
					(requestId) =>
						({
							requestId,
							type: "pick-entity-screen-cancel",
						}) satisfies PluginBridgePickEntityScreenCancel,
				),
			),
		);

	const editCollection = (request: EditCollectionRequest) =>
		sendRequest(
			"edit-collection-screen",
			(requestId) =>
				({
					...request,
					requestId,
					type: "edit-collection-screen",
				}) satisfies PluginBridgeEditCollectionScreen,
			(requestId) =>
				({
					requestId,
					type: "edit-collection-screen-cancel",
				}) satisfies PluginBridgeEditCollectionScreenCancel,
		);
	const addToCollection = (request: AddToCollectionRequest) =>
		sendRequest(
			"add-to-collection-screen",
			(requestId) =>
				({
					...request,
					requestId,
					type: "add-to-collection-screen",
				}) satisfies PluginBridgeAddToCollectionScreen,
			(requestId) =>
				({
					requestId,
					type: "add-to-collection-screen-cancel",
				}) satisfies PluginBridgeAddToCollectionScreenCancel,
		);
	const manageReminders = (request: RyotManageRemindersRequest) =>
		sendRequest(
			"manage-reminders-screen",
			(requestId) =>
				({
					requestId,
					type: "manage-reminders-screen",
					entityId: EntityId.make(request.entityId),
					...(request.parentEntityId === undefined
						? {}
						: { parentEntityId: EntityId.make(request.parentEntityId) }),
				}) satisfies PluginBridgeManageRemindersScreen,
			(requestId) =>
				({
					requestId,
					type: "manage-reminders-screen-cancel",
				}) satisfies PluginBridgeManageRemindersScreenCancel,
		);
	const reportEntity = (request: RyotReportEntityRequest) =>
		sendRequest(
			"report-entity-screen",
			(requestId) =>
				({
					requestId,
					type: "report-entity-screen",
					entityId: EntityId.make(request.entityId),
				}) satisfies PluginBridgeReportEntityScreen,
			(requestId) =>
				({
					requestId,
					type: "report-entity-screen-cancel",
				}) satisfies PluginBridgeReportEntityScreenCancel,
		);
	const share = (request: ShareRequest) =>
		sendRequest(
			"share-screen",
			(requestId) =>
				({ ...request, requestId, type: "share-screen" }) satisfies PluginBridgeShareScreen,
			(requestId) =>
				({ requestId, type: "share-screen-cancel" }) satisfies PluginBridgeShareScreenCancel,
		);
	const manageCollectionReviews = (request: RyotManageCollectionReviewsRequest) =>
		sendRequest(
			"manage-collection-reviews-screen",
			(requestId) =>
				({
					requestId,
					type: "manage-collection-reviews-screen",
					collectionId: EntityId.make(request.collectionId),
				}) satisfies PluginBridgeManageCollectionReviewsScreen,
			(requestId) =>
				({
					requestId,
					type: "manage-collection-reviews-screen-cancel",
				}) satisfies PluginBridgeManageCollectionReviewsScreenCancel,
		);
	const changeCollectionMembers = (request: ChangeCollectionMembersRequest) =>
		sendRequest(
			"change-collection-members-screen",
			(requestId) =>
				({
					...request,
					requestId,
					type: "change-collection-members-screen",
				}) satisfies PluginBridgeChangeCollectionMembersScreen,
			(requestId) =>
				({
					requestId,
					type: "change-collection-members-screen-cancel",
				}) satisfies PluginBridgeChangeCollectionMembersScreenCancel,
		);

	const client = createRyotClient({
		share,
		query,
		upload,
		describe,
		navigate,
		saveEntity,
		pickEntity,
		readAccount,
		reportEntity,
		resolveAssets,
		editCollection,
		addToCollection,
		manageReminders,
		invokeOperation,
		submitBackground,
		readUserSettings,
		mutateCollection,
		requestEnrichment,
		navigatePageSearch,
		accessDeviceStorage,
		manageCollectionReviews,
		changeCollectionMembers,
		setCalendarSourceVisibility,
		device: (request: PluginDeviceRequest) =>
			sendRequest("device", (requestId) => ({ ...request, requestId, type: "device-request" })),
		openExternalLink: (request) =>
			sendRequest("external-link", (requestId) => ({
				...request,
				requestId,
				type: "external-link-request",
			})),
		iosLiveActivity: (request: PluginIosLiveActivityRequest) =>
			sendRequest("ios-live-activity", (requestId) => ({
				...request,
				requestId,
				type: "ios-live-activity-request",
			})),
		subscribeBackgroundSettled: (listener) => {
			if (state === "closing" || state === "failed" || state === "disposed") {
				throw new RyotClientError({ reason: terminalReason ?? "transport" });
			}
			return backgroundListeners.subscribe(listener);
		},
		overlays: {
			setDismissHandler: (handler) => {
				dismissOverlay = handler;
			},
			setCount: (count) => {
				overlayCount = count;
				if (state === "active") {
					post({ count, type: "overlay-state" } satisfies PluginBridgeOverlayState);
				}
			},
		},
		registerFlush: (flush) => {
			flushHandlers.add(flush);
			post({ enabled: true, type: "persistence-state" });
			return () => {
				flushHandlers.delete(flush);
				if (state === "active") {
					post({ type: "persistence-state", enabled: flushHandlers.size > 0 });
				}
			};
		},
		theme: {
			getSnapshot: () => {
				if (state === "closing" || state === "failed" || state === "disposed") {
					throw new RyotClientError({ reason: terminalReason ?? "transport" });
				}
				return theme;
			},
			subscribe: (listener) => {
				if (state === "closing" || state === "failed" || state === "disposed") {
					throw new RyotClientError({ reason: terminalReason ?? "transport" });
				}
				return themeListeners.subscribe(listener);
			},
		},
		pluginIdentity: (packageId) => {
			if (state === "closing" || state === "failed" || state === "disposed") {
				throw new RyotClientError({ reason: terminalReason ?? "disposed" });
			}
			const matches = pluginContributors().filter(
				(contributor) => contributor.packageId === packageId,
			);
			const contributor = matches[0];
			if (matches.length !== 1 || contributor === undefined) {
				throw new RyotClientError({ reason: "invalid-request" });
			}
			return { kind: "local", pluginId: contributor.pluginId };
		},
		watchEntities: (interest, onUpdate) => {
			if (state !== "active") {
				throw new RyotClientError({ reason: terminalReason ?? "transport" });
			}
			const owner = { interest, onUpdate };
			interestOwners.add(owner);
			publishInterest();
			return {
				dispose: () => {
					if (interestOwners.delete(owner)) {
						publishInterest();
					}
				},
				update: (next) => {
					if (state !== "active") {
						throw new RyotClientError({ reason: terminalReason ?? "transport" });
					}
					owner.interest = next;
					publishInterest();
				},
			};
		},
	});

	const fatal = () => finish("failed", "protocol", true);
	const forwardKernelShortcut = (shortcut: KernelShortcut) => {
		if (state === "active") {
			post({ shortcut, type: "kernel-shortcut" } satisfies PluginBridgeKernelShortcut);
		}
	};
	const acceptLocation = ({
		key,
		index,
		compact,
		leading,
		edgeBack,
		location,
	}: Omit<PluginBridgeLocation, "type">) => {
		let accepted: PluginNavigationSnapshot;
		try {
			accepted = navigationStore.setLocation({
				leading,
				compact,
				edgeBack,
				entry: { key, index, location },
			});
		} catch {
			finish("failed", "protocol", true);
			return;
		}
		if (state !== "ready" && state !== "active") {
			return;
		}
		const acceptedEntry = accepted.entry;
		if (acceptedEntry === undefined) {
			finish("failed", "protocol", true);
			return;
		}
		if (
			!post({
				type: "screen-state",
				key: acceptedEntry.key,
				index: acceptedEntry.index,
				hasPreviousScreen: accepted.screens.length > 1,
			} satisfies PluginBridgeScreenState)
		) {
			return;
		}
		const activating = state === "ready";
		hasLocation = true;
		activate();
		if (activating && overlayCount > 0) {
			post({ count: overlayCount, type: "overlay-state" } satisfies PluginBridgeOverlayState);
		}
		if (activating) {
			publishContentHeight();
		}
	};

	port.addEventListener(
		"message",
		(event) => {
			if (state === "failed" || state === "disposed" || state === "closing") {
				return;
			}
			if (isUnknownHostMessage(event.data)) {
				return;
			}
			const decoded = decodeHostMessage(event.data);
			if (Result.isFailure(decoded)) {
				finish("failed", "protocol", true);
				return;
			}
			const message = decoded.success;
			switch (message.type) {
				case "theme":
					applyThemeMode(message.mode);
					theme = { resolvedMode: message.mode };
					themeListeners.notify();
					return;
				case "locale":
					locale.update(message);
					return;
				case "capture": {
					const { requestId } = message;
					Effect.runFork(
						renderCapture.pipe(
							Effect.matchCause({
								onSuccess: (image): PluginBridgeCaptureResult => ({
									image,
									requestId,
									outcome: "success",
									type: "capture-result",
								}),
								onFailure: (): PluginBridgeCaptureResult => ({
									requestId,
									outcome: "failure",
									type: "capture-result",
									reason: kernelMessage("error.plugins.capture-failed"),
								}),
							}),
							Effect.tap((result) =>
								Effect.sync(() => {
									if (state === "active") {
										post(result);
									}
								}),
							),
						),
					);
					return;
				}
				case "document":
					contributors = message.page?.contributors ?? [];
					resetDocument();
					onDocument?.(message.documentKey, message.page);
					acceptLocation(message.navigation);
					return;
				case "location":
					acceptLocation(message);
					return;
				case "viewport":
					navigationStore.setViewport({
						safeAreaTop: message.safeAreaTop,
						safeAreaBottom: message.safeAreaBottom,
					});
					return;
				case "page-refresh":
					client.mutationCompleted.hint();
					return;
				case "asset-result":
					settle(
						"asset",
						message.requestId,
						message.outcome === "failure"
							? message
							: { outcome: "success", value: message.resolutions },
					);
					return;
				case "flush-request":
					Effect.runFork(
						Effect.forEach([...flushHandlers], (flush) => flush(), { discard: true }).pipe(
							Effect.matchCause({ onSuccess: () => true, onFailure: () => false }),
							Effect.tap((flushed) =>
								Effect.sync(() => {
									if (state === "active") {
										post({ flushed, type: "flush-result", requestId: message.requestId });
									}
								}),
							),
						),
					);
					return;
				case "device-result":
					settle("device", message.requestId, message);
					return;
				case "upload-result": {
					if (message.outcome === "failure") {
						settle("upload", message.requestId, message);
						return;
					}
					const { type: _type, outcome: _outcome, requestId: _requestId, ...value } = message;
					settle("upload", message.requestId, { value, outcome: "success" });
					return;
				}
				case "ryotql-result":
					settle(
						"ryotql",
						message.requestId,
						message.outcome === "failure"
							? message
							: { outcome: "success", value: message.response },
					);
					return;
				case "entity-updated":
					for (const owner of Array.from(interestOwners)) {
						if (
							interestOwners.has(owner) &&
							(owner.interest.foreground.includes(message.entityId) ||
								owner.interest.visible.includes(message.entityId))
						) {
							owner.onUpdate({ reason: message.reason, entityId: message.entityId });
						}
					}
					return;
				case "account-result":
					settle(
						"account",
						message.requestId,
						message.outcome === "failure"
							? message
							: { outcome: "success", value: message.account },
					);
					return;
				case "dismiss-overlay": {
					try {
						dismissOverlay();
					} catch {
						// A failed overlay callback is acknowledged without taking down the document.
					}
					post({
						requestId: message.requestId,
						type: "dismiss-overlay-result",
					} satisfies PluginBridgeDismissOverlayResult);
					return;
				}
				case "lifecycle-close":
					finish(message.reason, message.reason === "disposed" ? "disposed" : "protocol", false);
					return;
				case "operation-result":
					settle(
						"operation",
						message.requestId,
						message.outcome === "failure"
							? message
							: {
									outcome: "success",
									value: { value: message.value, committed: message.committed },
								},
					);
					return;
				case "enrichment-result":
					settle(
						"enrichment",
						message.requestId,
						message.outcome === "failure"
							? message
							: { outcome: "success", value: { enrichmentRequestId: message.enrichmentRequestId } },
					);
					return;
				case "collection-result":
					settle(
						"collection",
						message.requestId,
						message.outcome === "failure"
							? message
							: { outcome: "success", value: message.response },
					);
					return;
				case "page-shortcut-press":
					for (const press of pageShortcuts.get(message.shortcut) ?? []) {
						press();
					}
					return;
				case "share-screen-result":
					settle("share-screen", message.requestId, message);
					return;
				case "external-link-result":
					settle(
						"external-link",
						message.requestId,
						message.outcome === "failure"
							? message
							: { outcome: "success", value: { outcome: "success" } },
					);
					return;
				case "user-settings-result":
					settle(
						"user-settings",
						message.requestId,
						message.outcome === "failure"
							? message
							: { outcome: "success", value: message.settings },
					);
					return;
				case "device-storage-result":
					settle("device-storage", message.requestId, message);
					return;
				case "ios-live-activity-result":
					settle("ios-live-activity", message.requestId, message);
					return;
				case "pick-entity-screen-result":
					settle("pick-entity-screen", message.requestId, message);
					return;
				case "entity-editor-save-result":
					settle(
						"entity-editor-save",
						message.requestId,
						message.outcome === "failure" ? message : { outcome: "success", value: message.output },
					);
					return;
				case "report-entity-screen-result":
					settle("report-entity-screen", message.requestId, message);
					return;
				case "background-operation-settled":
					backgroundListeners.notify(message);
					return;
				case "background-operation-accepted":
					settle(
						"background-operation",
						message.requestId,
						message.outcome === "failure"
							? message
							: { outcome: "success", value: message.submissionId },
					);
					return;
				case "edit-collection-screen-result":
					settle("edit-collection-screen", message.requestId, message);
					return;
				case "manage-reminders-screen-result":
					settle("manage-reminders-screen", message.requestId, message);
					return;
				case "add-to-collection-screen-result":
					settle("add-to-collection-screen", message.requestId, message);
					return;
				case "calendar-source-visibility-result":
					settle(
						"calendar-source-visibility",
						message.requestId,
						message.outcome === "failure" ? message : { value: null, outcome: "success" },
					);
					return;
				case "manage-collection-reviews-screen-result":
					settle("manage-collection-reviews-screen", message.requestId, message);
					return;
				case "change-collection-members-screen-result":
					settle("change-collection-members-screen", message.requestId, message);
					return;
				default: {
					throw new Error("Unhandled plugin host message", { cause: message satisfies never });
				}
			}
		},
		{ signal: listeners.signal },
	);
	port.addEventListener("messageerror", () => finish("failed", "transport", true), {
		signal: listeners.signal,
	});
	applyThemeMode(init.mode);
	if (init.inline) {
		root.setAttribute("data-inline", "");
	}
	navigationStore.setViewport({
		safeAreaTop: init.safeAreaTop,
		safeAreaBottom: init.safeAreaBottom,
	});

	try {
		port.start();
		post({
			format: metadata.format,
			sessionId: init.sessionId,
			compositionHash: metadata.hash,
			apiVersion: metadata.apiVersion,
			bridgeVersion: metadata.bridgeVersion,
			compilerVersion: metadata.compilerVersion,
		} satisfies PluginBridgeReady);
	} catch {
		finish("failed", "transport", false);
	}

	return {
		fatal,
		client,
		locale,
		navigation,
		page: init.page,
		forwardKernelShortcut,
		dispose: () => finish("disposed", "disposed", true),
	};
};
