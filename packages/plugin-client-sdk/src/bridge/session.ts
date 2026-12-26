import type { ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import type { EntityEditorSaveRequest } from "@ryot-io/contract/modules/entities/editor";
import { MAX_INTEREST_ENTITY_IDS } from "@ryot-io/contract/modules/live-updates/messages";
import { SavedViewReference } from "@ryot-io/contract/modules/plugins/references";
import type {
	PluginDescribeRequest,
	PluginExecutionRequest,
} from "@ryot-io/contract/modules/ryotql/request";
import { EntityId, type PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import type { DisplayText } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	type AddToCollectionRequest,
	type BridgeCancel,
	bridgeCapability,
	type BridgeRequestInput,
	bridgeRequests,
	type BridgeResult,
	type ChangeCollectionMembersRequest,
	CLIENT_BRIDGE_MAX_PENDING_REQUESTS,
	type ClientCompositionMetadata,
	type ClientPageContext,
	type EditCollectionRequest,
	type EntityWatch,
	entityWatchLevels,
	type KernelShortcut,
	PickEntityRequest,
	PLUGIN_HEADER_TITLE_MAX,
	type PluginBridgeBackgroundOperationSettled,
	type PluginBridgeCaptureResult,
	type PluginBridgeContentHeight,
	type PluginBridgeDismissOverlayResult,
	type PluginBridgeHeader,
	PluginBridgeHostMessage,
	type PluginBridgeInit,
	type PluginBridgeKernelShortcut,
	type PluginBridgeLocation,
	type PluginBridgeNavigate,
	type PluginBridgeNavigateBack,
	type PluginBridgeOpenDrawer,
	type PluginBridgeOverlayState,
	type PluginBridgePageSearch,
	type PluginBridgePageShortcuts,
	type PluginBridgeReady,
	type PluginBridgeScreenState,
	type PluginCalendarSourceVisibilityRequest,
	type PluginDeviceRequest,
	type PluginEnrichmentRequest,
	type PluginIosLiveActivityRequest,
	type PluginThemeSnapshot,
	type PluginUploadRequest,
	type RyotClientErrorReason,
	type ShareRequest,
	watchesEntity,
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
	readonly type: BridgeResult["type"];
	readonly complete: (result: Effect.Effect<unknown, RyotClientError>) => void;
};

const resultValue = (result: Extract<BridgeResult, { readonly outcome: "success" }>) => {
	if ("value" in result && result.type !== "operation-result") {
		return result.value;
	}
	switch (result.type) {
		case "asset-result":
			return result.resolutions;
		case "ryotql-result":
		case "collection-result":
			return result.response;
		case "upload-result": {
			const { type: _type, requestId: _id, outcome: _outcome, ...value } = result;
			return value;
		}
		case "account-result":
			return result.account;
		case "operation-result":
			return { value: result.value, committed: result.committed };
		case "enrichment-result":
			return { enrichmentRequestId: result.enrichmentRequestId };
		case "external-link-result":
			return { outcome: result.outcome };
		case "user-settings-result":
			return result.settings;
		case "entity-editor-save-result":
			return result.output;
		case "background-operation-accepted":
			return result.submissionId;
		case "calendar-source-visibility-result":
			return null;
	}
	throw new Error("Unhandled bridge result", { cause: result satisfies never });
};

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

type OpenOverlays = Omit<PluginBridgeOverlayState, "type">;

type PluginCodeContributor = Extract<
	ClientPageContext["contributors"][number],
	{ readonly kind: "plugin" }
>;

const noOverlays: OpenOverlays = { count: 0, covering: 0 };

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
	let overlays: OpenOverlays = noOverlays;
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
	let postedInterest = JSON.stringify(entityWatchLevels({ visible: [], foreground: [] }));
	const publishInterest = () => {
		const owned = [...interestOwners].map(({ interest }) => interest);
		const levels = entityWatchLevels({
			visible: owned.flatMap(({ visible }) => visible),
			assets: owned.flatMap(({ assets = [] }) => assets),
			foreground: owned.flatMap(({ foreground }) => foreground),
		});
		const assets = levels.assets.slice(0, MAX_INTEREST_ENTITY_IDS);
		const foreground = levels.foreground.slice(0, MAX_INTEREST_ENTITY_IDS - assets.length);
		const visible = levels.visible.slice(
			0,
			MAX_INTEREST_ENTITY_IDS - assets.length - foreground.length,
		);
		const selected = { assets, visible, foreground };
		const serialized = JSON.stringify(selected);
		if (serialized === postedInterest) {
			return;
		}
		if (!post({ ...selected, type: "entity-watches" })) {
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
		overlays = noOverlays;
		post({ ...overlays, type: "overlay-state" } satisfies PluginBridgeOverlayState);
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

	const sendRequest = (message: BridgeRequestInput): Effect.Effect<unknown, RyotClientError> =>
		Effect.callback<unknown, RyotClientError>((complete) => {
			if (state !== "active") {
				complete(Effect.fail(new RyotClientError({ reason: terminalReason ?? "transport" })));
				return Effect.void;
			}
			const [type, cancel] = bridgeRequests[message.type];
			const requestId = `${bridgeCapability(message.type)}-${++nextRequestId}`;
			if (!admit(requestId, { type, complete })) {
				return Effect.void;
			}
			post({ ...message, requestId });
			return Effect.sync(() => {
				if (pending.delete(requestId) && cancel && state === "active") {
					post({ requestId, type: cancel } satisfies BridgeCancel);
				}
			});
		});

	const query = (request: PluginExecutionRequest) =>
		sendRequest({ request, action: "execute", type: "ryotql-request" });
	const describe = (request: PluginDescribeRequest) =>
		sendRequest({ request, action: "describe", type: "ryotql-request" });
	const resolveAssets = (assets: readonly ManagedAssetLocator[]) =>
		sendRequest({ assets: [...assets], type: "asset-request" });
	const invokeOperation = (operation: OperationAdapterRequest) =>
		sendRequest({
			input: operation.input,
			type: "operation-request",
			operationSlug: operation.slug,
			packageId: PluginPackageId.make(operation.packageId),
			...(operation.idempotencyKey === undefined
				? {}
				: { idempotencyKey: operation.idempotencyKey }),
			...(operation.submittedAt === undefined ? {} : { submittedAt: operation.submittedAt }),
		});
	const submitBackground = (submission: BackgroundOperationAdapterRequest) =>
		sendRequest({
			input: submission.input,
			label: submission.label,
			operationSlug: submission.slug,
			submittedAt: submission.submittedAt,
			type: "background-operation-request",
			idempotencyKey: submission.idempotencyKey,
			packageId: PluginPackageId.make(submission.packageId),
		});
	const mutateCollection = (collection: CollectionAdapterRequest) =>
		sendRequest({ ...collection, type: "collection-request" });
	const setCalendarSourceVisibility = (request: PluginCalendarSourceVisibilityRequest) =>
		sendRequest({ ...request, type: "calendar-source-visibility-request" });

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
					sendRequest({ ...request, type: "entity-editor-save-request" }),
				);
	};
	const accessDeviceStorage = (entry: DeviceStorageAdapterRequest) =>
		whenPluginContributor(entry.pluginId, () =>
			sendRequest({ ...entry, type: "device-storage-request" }),
		);
	const readUserSettings = (pluginId: PluginId) =>
		whenPluginContributor(pluginId, () => sendRequest({ pluginId, type: "user-settings-request" }));
	const requestEnrichment = (request: PluginEnrichmentRequest) =>
		whenPluginContributor(request.pluginId, () =>
			sendRequest({ ...request, type: "enrichment-request" }),
		);

	const settle = (result: BridgeResult) => {
		const call = pending.get(result.requestId);
		if (call?.type !== result.type || !pending.delete(result.requestId)) {
			return;
		}
		if (result.outcome === "success") {
			call.complete(Effect.succeed(resultValue(result)));
		} else if (result.reason === "operation-rejected") {
			call.complete(Effect.fail(new OperationRejected({ rejection: result.message })));
		} else if (result.reason === "changes-conflict") {
			call.complete(Effect.fail(new ChangesConflict({ conflict: result.conflict })));
		} else {
			call.complete(Effect.fail(new RyotClientError({ reason: result.reason })));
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
		Schema.decodeEffect(PickEntityRequest)(request).pipe(
			Effect.mapError(() => new RyotClientError({ reason: "invalid-request" })),
			Effect.flatMap((decoded) => sendRequest({ ...decoded, type: "pick-entity-screen" })),
		);
	const editCollection = (request: EditCollectionRequest) =>
		sendRequest({ ...request, type: "edit-collection-screen" });
	const addToCollection = (request: AddToCollectionRequest) =>
		sendRequest({ ...request, type: "add-to-collection-screen" });
	const manageReminders = (request: RyotManageRemindersRequest) =>
		sendRequest({
			type: "manage-reminders-screen",
			entityId: EntityId.make(request.entityId),
			...(request.parentEntityId === undefined
				? {}
				: { parentEntityId: EntityId.make(request.parentEntityId) }),
		});
	const reportEntity = (request: RyotReportEntityRequest) =>
		sendRequest({ type: "report-entity-screen", entityId: EntityId.make(request.entityId) });
	const share = (request: ShareRequest) => sendRequest({ ...request, type: "share-screen" });
	const manageCollectionReviews = (request: RyotManageCollectionReviewsRequest) =>
		sendRequest({
			type: "manage-collection-reviews-screen",
			collectionId: EntityId.make(request.collectionId),
		});
	const changeCollectionMembers = (request: ChangeCollectionMembersRequest) =>
		sendRequest({ ...request, type: "change-collection-members-screen" });

	const client = createRyotClient({
		share,
		query,
		describe,
		navigate,
		saveEntity,
		pickEntity,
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
		readAccount: () => sendRequest({ type: "account-request" }),
		openExternalLink: (request) => sendRequest({ ...request, type: "external-link-request" }),
		upload: (request: PluginUploadRequest) => sendRequest({ ...request, type: "upload-request" }),
		device: (request: PluginDeviceRequest) => sendRequest({ ...request, type: "device-request" }),
		iosLiveActivity: (request: PluginIosLiveActivityRequest) =>
			sendRequest({ ...request, type: "ios-live-activity-request" }),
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
			setOpen: (open) => {
				overlays = open;
				if (state === "active") {
					post({ ...open, type: "overlay-state" } satisfies PluginBridgeOverlayState);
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
		if (activating && overlays.count > 0) {
			post({ ...overlays, type: "overlay-state" } satisfies PluginBridgeOverlayState);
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
			if ("requestId" in message && "outcome" in message) {
				settle(message);
				return;
			}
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
						...(message.inlineBox === undefined ? {} : { inlineBox: message.inlineBox }),
					});
					return;
				case "page-refresh":
					client.mutationCompleted.hint();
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
				case "entity-updated":
					for (const owner of Array.from(interestOwners)) {
						if (interestOwners.has(owner) && watchesEntity(owner.interest, message.entityId)) {
							owner.onUpdate({ reason: message.reason, entityId: message.entityId });
						}
					}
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
				case "page-shortcut-press":
					for (const press of pageShortcuts.get(message.shortcut) ?? []) {
						press();
					}
					return;
				case "background-operation-settled":
					backgroundListeners.notify(message);
					return;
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
