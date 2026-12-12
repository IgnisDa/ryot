import type { EntityEditorSaveRequest } from "@ryot-io/contract/modules/entities/editor";
import type { ClientPageCodeContributor } from "@ryot-io/contract/modules/pages/schemas";
import type { PluginMessageCatalogs } from "@ryot-io/contract/modules/plugins/schemas";
import { PLUGIN_CAPTURE_MAX_EDGE } from "@ryot-io/contract/modules/plugins/workspaces";
import { strictStruct } from "@ryot-io/contract/schema/utils";
import { catalogLocale, catalogLocales, type CatalogRegistry } from "@ryot-io/i18n/catalog";
import { textDirection } from "@ryot-io/i18n/locale";
import { type DisplayText, KERNEL_NAMESPACE, messageNamespaces } from "@ryot-io/i18n/message";
import {
	type AddToCollectionOutcome,
	type AddToCollectionRequest,
	type BackgroundSubmissionOutcome,
	type ChangeCollectionMembersOutcome,
	type ChangeCollectionMembersRequest,
	CLIENT_API_VERSION,
	CLIENT_ARTIFACT_FORMAT,
	CLIENT_BRIDGE_MAX_PENDING_REQUESTS,
	CLIENT_BRIDGE_PROTOCOL_VERSION,
	CLIENT_COMPILER_VERSION,
	type ClientPageContext,
	type DeviceStorageOutcome,
	type DeviceStorageRequest,
	type EditCollectionOutcome,
	type EditCollectionRequest,
	type ExternalLinkOutcome,
	type ExternalLinkRequest,
	isPageShortcut,
	type KernelShortcut,
	type ManageCollectionReviewsOutcome,
	type ManageCollectionReviewsRequest,
	type ManageRemindersOutcome,
	type ManageRemindersRequest,
	type PageShortcutKey,
	type PickEntityOutcome,
	type PluginAccountOutcome,
	type PluginAssetOutcome,
	type PluginAssetRequest,
	type PluginBackgroundOperationAcceptance,
	type PluginBackgroundOperationRequest,
	type PluginBridgeAssetCancel,
	type PluginBridgeAssetRequest,
	type PluginBridgeBackgroundOperationRequest,
	type PluginBridgeBackgroundOperationSettled,
	type PluginBridgeCalendarSourceVisibilityRequest,
	type PluginBridgeCapture,
	type PluginBridgeCaptureResult,
	PluginBridgeClientMessage,
	type PluginBridgeCollectionRequest,
	type PluginBridgeDeviceStorageRequest,
	type PluginBridgeDismissOverlay,
	type PluginBridgeDismissOverlayResult,
	type PluginBridgeDocument,
	type PluginBridgeEnrichmentRequest,
	type PluginBridgeEntitySaveRequest,
	type PluginBridgeHeader,
	PluginBridgeHostMessage,
	type PluginBridgeInit,
	PluginBridgeLifecycleClose,
	type PluginBridgeLocale,
	type PluginBridgeLocation,
	type PluginBridgeNavigate,
	type PluginBridgeOperationRequest,
	type PluginBridgeOverlayState,
	type PluginBridgePageRefresh,
	type PluginBridgePageSearch,
	type PluginBridgePageShortcutPress,
	type PluginBridgePickEntityScreen,
	PluginBridgeReady,
	type PluginBridgeRyotQLCancel,
	type PluginBridgeRyotQLRequest,
	type PluginBridgeTheme,
	type PluginBridgeUploadRequest,
	type PluginBridgeUserSettingsRequest,
	type PluginBridgeViewport,
	type PluginCalendarSourceVisibilityOutcome,
	type PluginCalendarSourceVisibilityRequest,
	type PluginCollectionOutcome,
	type PluginCollectionRequest,
	type PluginDeviceOutcome,
	type PluginDeviceRequest,
	type PluginEnrichmentOutcome,
	type PluginEnrichmentRequest,
	type PluginEntitySaveOutcome,
	type PluginIosLiveActivityOutcome,
	type PluginIosLiveActivityRequest,
	type PluginOperationOutcome,
	type PluginOperationRequest,
	type PluginRyotQLOutcome,
	type PluginRyotQLRequest,
	type PluginThemeSnapshot,
	type PluginUploadOutcome,
	type PluginUploadRequest,
	type PluginUserSettingsOutcome,
	type PluginUserSettingsRequest,
	type SharePublicationOutcome,
	type SharePublicationRequest,
} from "@ryot-io/plugin-client-contract";
import type { EntityWatchSubscription } from "@ryot-io/plugin-client-sdk";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Cause, Effect, Fiber, Match, Option, Result, Schema } from "effect";

import type {
	BackgroundSubmissionBinding,
	BackgroundSubmissionReservation,
} from "#/modules/background-submissions/service";
import type { WatchEntities } from "#/modules/entity-watches/service";
import {
	type PreviewCapture,
	PreviewCaptureError,
	previewCaptureFailed,
} from "#/modules/pages/capture/service";
import type { PageScreenReadiness } from "#/modules/shell/page-presentation";

const HANDSHAKE_TIMEOUT_MS = 15_000;
const OVERLAY_DISMISS_TIMEOUT_MS = 1_000;
const CAPTURE_TIMEOUT = "30 seconds";
// Twice the RGBA pixels of a square at the largest capture edge, above any PNG of a capture.
const CAPTURE_SOURCE_MAX_BYTES = 2 * 4 * PLUGIN_CAPTURE_MAX_EDGE ** 2;

export type PluginBridgeLocaleState = Omit<PluginBridgeLocale, "type">;

export type PluginBridgeNavigationState = Omit<PluginBridgeLocation, "type">;

type PluginBridgeViewportInsets = Omit<PluginBridgeViewport, "type">;

/**
 * Plugin and page documents receive the kernel catalog and their plugin contributors' catalogs.
 * Kernel renderers render served messages from any installed plugin, so their documents receive all.
 */
export const bridgeCatalogNamespaces = (
	contributors: readonly ClientPageCodeContributor[],
): undefined | ReadonlySet<string> =>
	contributors.some(({ kind }) => kind === "kernel-renderer")
		? undefined
		: new Set([
				KERNEL_NAMESPACE,
				...contributors.flatMap((contributor) =>
					contributor.kind === "plugin" ? [contributor.pluginId] : [],
				),
			]);

/** Whether a document may show display text: user text, or messages from catalogs it receives. */
export const isDisplayTextAllowed = (
	text: DisplayText,
	namespaces: undefined | ReadonlySet<string>,
) =>
	typeof text === "string" ||
	namespaces === undefined ||
	[...messageNamespaces(text)].every((namespace) => namespaces.has(namespace));

/**
 * Catalogs a page serves with its document, such as a draft preview's or a publication's composed
 * revisions', replace those plugins' installed ones.
 */
export const servedCatalogRegistry = (
	registry: CatalogRegistry,
	served: Readonly<Record<string, PluginMessageCatalogs>>,
): CatalogRegistry => {
	const next = new Map(registry);
	for (const [pluginId, catalogs] of Object.entries(served)) {
		next.set(pluginId, new Map(Object.entries(catalogs)));
	}
	return next;
};

/**
 * While plugin catalogs load, every plugin namespace the document may render is pending: its listed
 * namespaces, or for a document receiving all catalogs, every registered plugin namespace.
 */
export const bridgeLocaleState = (
	locale: string,
	registry: CatalogRegistry,
	namespaces: undefined | ReadonlySet<string>,
	pluginCatalogsLoading: boolean,
): PluginBridgeLocaleState => {
	const chain = catalogLocales(registry, locale);
	const pendingNamespaces = pluginCatalogsLoading
		? [...(namespaces ?? registry.keys())].filter((namespace) => namespace !== KERNEL_NAMESPACE)
		: [];
	return {
		locale,
		pendingNamespaces,
		dir: textDirection(catalogLocale(registry, locale)),
		catalogs: [...registry].flatMap(([namespace, catalogs]) =>
			namespaces?.has(namespace) === false
				? []
				: chain.flatMap((candidate) => {
						const catalog = catalogs.get(candidate);
						return catalog === undefined ? [] : [{ catalog, namespace, locale: candidate }];
					}),
		),
	};
};
export type PluginBridgeSession = {
	readonly close: () => void;
	readonly sendPageRefresh: () => void;
	readonly requestCapture: PreviewCapture;
	readonly requestOverlayDismiss: () => boolean;
	readonly requestFlush: () => Effect.Effect<boolean>;
	readonly sendTheme: (theme: PluginThemeSnapshot) => void;
	readonly sendShortcut: (shortcut: PageShortcutKey) => void;
	readonly sendLocale: (locale: PluginBridgeLocaleState) => void;
	readonly sendViewport: (insets: PluginBridgeViewportInsets) => void;
	readonly sendLocation: (navigation: PluginBridgeNavigationState) => void;
	readonly sendDocument: (
		documentKey: string,
		page: ClientPageContext,
		navigation: PluginBridgeNavigationState,
	) => void;
};

type PluginBridgeState = "ready" | "active" | "failed" | "closing" | "disposed";

type HostScreenType =
	| "pick-entity-screen"
	| "edit-collection-screen"
	| "manage-reminders-screen"
	| "share-publication-screen"
	| "add-to-collection-screen"
	| "manage-collection-reviews-screen"
	| "change-collection-members-screen";

type PendingRequest = {
	readonly fiber: Fiber.Fiber<unknown, unknown>;
	readonly type:
		| "asset"
		| "device"
		| "ryotql"
		| "upload"
		| "account"
		| "operation"
		| "collection"
		| "enrichment"
		| HostScreenType
		| "external-link"
		| "user-settings"
		| "device-storage"
		| "ios-live-activity"
		| "entity-editor-save"
		| "background-operation"
		| "calendar-source-visibility";
};

const hostScreenTypes: ReadonlySet<PendingRequest["type"]> = new Set<HostScreenType>([
	"pick-entity-screen",
	"edit-collection-screen",
	"manage-reminders-screen",
	"share-publication-screen",
	"add-to-collection-screen",
	"manage-collection-reviews-screen",
	"change-collection-members-screen",
]);

export type PluginBridgeHostHandlers = {
	readonly documentKey: string;
	readonly compositionHash: string;
	readonly page?: ClientPageContext;
	readonly onOpenDrawer: () => void;
	readonly onNavigateBack: () => void;
	readonly watchEntities: WatchEntities;
	readonly viewport: PluginBridgeViewportInsets;
	readonly navigation: PluginBridgeNavigationState;
	readonly onOverlayState: (count: number) => void;
	readonly onNavigate: (request: PluginBridgeNavigate) => void;
	readonly onKernelShortcut: (shortcut: KernelShortcut) => void;
	readonly onAccount: () => Effect.Effect<PluginAccountOutcome>;
	readonly onPageSearch: (request: PluginBridgePageSearch) => void;
	readonly onAssets: (request: PluginAssetRequest) => Effect.Effect<PluginAssetOutcome>;
	readonly onDevice: (request: PluginDeviceRequest) => Effect.Effect<PluginDeviceOutcome>;
	readonly onUpload: (request: PluginUploadRequest) => Effect.Effect<PluginUploadOutcome>;
	readonly onExternalLink: (request: ExternalLinkRequest) => Effect.Effect<ExternalLinkOutcome>;
	readonly onDeviceStorage: (request: DeviceStorageRequest) => Effect.Effect<DeviceStorageOutcome>;
	readonly onPickEntity: (
		request: PluginBridgePickEntityScreen,
	) => Effect.Effect<PickEntityOutcome>;
	readonly onEditCollection: (
		request: EditCollectionRequest,
	) => Effect.Effect<EditCollectionOutcome>;
	readonly onCollection: (
		request: PluginCollectionRequest,
	) => Effect.Effect<PluginCollectionOutcome>;
	readonly onEntitySave: (
		request: EntityEditorSaveRequest,
	) => Effect.Effect<PluginEntitySaveOutcome>;
	readonly onEnrichment: (
		request: PluginEnrichmentRequest,
	) => Effect.Effect<PluginEnrichmentOutcome>;
	readonly onAddToCollection: (
		request: AddToCollectionRequest,
	) => Effect.Effect<AddToCollectionOutcome>;
	readonly onManageReminders: (
		request: ManageRemindersRequest,
	) => Effect.Effect<ManageRemindersOutcome>;
	readonly onSharePublication: (
		request: SharePublicationRequest,
	) => Effect.Effect<SharePublicationOutcome>;
	readonly onUserSettings: (
		request: PluginUserSettingsRequest,
	) => Effect.Effect<PluginUserSettingsOutcome>;
	readonly onIosLiveActivity: (
		request: PluginIosLiveActivityRequest,
	) => Effect.Effect<PluginIosLiveActivityOutcome>;
	readonly onManageCollectionReviews: (
		request: ManageCollectionReviewsRequest,
	) => Effect.Effect<ManageCollectionReviewsOutcome>;
	readonly onChangeCollectionMembers: (
		request: ChangeCollectionMembersRequest,
	) => Effect.Effect<ChangeCollectionMembersOutcome>;
	readonly onCalendarSourceVisibility: (
		request: PluginCalendarSourceVisibilityRequest,
	) => Effect.Effect<PluginCalendarSourceVisibilityOutcome>;
	readonly onBackgroundOperation: (
		request: PluginBackgroundOperationRequest,
		binding: BackgroundSubmissionBinding,
	) => Effect.Effect<BackgroundOperationAcceptance>;
};

type BackgroundOperationAcceptance =
	| Extract<PluginBackgroundOperationAcceptance, { readonly outcome: "failure" }>
	| { readonly outcome: "success"; readonly reservation: BackgroundSubmissionReservation };

type PluginBridgeOptions = PluginBridgeHostHandlers & {
	readonly port: MessagePort;
	readonly timeoutMs?: number;
	readonly onReady: () => void;
	readonly onFailure: () => void;
	readonly theme: PluginThemeSnapshot;
	readonly locale: PluginBridgeLocaleState;
	readonly onHeader: (request: PluginBridgeHeader) => void;
	readonly onScreenState: (state: PageScreenReadiness) => void;
	readonly onPageShortcuts: (shortcuts: readonly PageShortcutKey[]) => void;
	readonly scheduleOverlayDismissTimeout?: (onTimeout: () => void) => () => void;
	readonly onRyotQL: (request: PluginRyotQLRequest) => Effect.Effect<PluginRyotQLOutcome>;
	readonly onOperation: (request: PluginOperationRequest) => Effect.Effect<PluginOperationOutcome>;
	readonly onDiagnostic: (diagnostic: {
		readonly cause: unknown;
		readonly requestId: string;
		readonly type: PendingRequest["type"];
	}) => void;
};

const decodeReady = Schema.decodeUnknownResult(PluginBridgeReady);
const decodeHostMessage = Schema.decodeUnknownResult(PluginBridgeHostMessage);
const encodeHostMessage = Schema.encodeResult(PluginBridgeHostMessage);
const decodeClientMessage = Schema.decodeUnknownResult(PluginBridgeClientMessage);
const decodeLifecycleClose = Schema.decodeUnknownResult(PluginBridgeLifecycleClose);
const decodeExternalLinkEnvelope = Schema.decodeUnknownResult(
	strictStruct({
		url: Schema.Unknown,
		requestId: Schema.String,
		type: Schema.Literal("external-link-request"),
	}),
);

const isExpectedReady = (ready: PluginBridgeReady, init: PluginBridgeInit) =>
	ready.sessionId === init.sessionId && ready.compositionHash === init.compositionHash;

export function openPluginBridge(options: PluginBridgeOptions): PluginBridgeSession {
	const { port } = options;
	const init: PluginBridgeInit = {
		sessionId: createUuid(),
		apiVersion: CLIENT_API_VERSION,
		format: CLIENT_ARTIFACT_FORMAT,
		...options.locale,
		mode: options.theme.resolvedMode,
		compositionHash: options.compositionHash,
		compilerVersion: CLIENT_COMPILER_VERSION,
		safeAreaTop: options.viewport.safeAreaTop,
		bridgeVersion: CLIENT_BRIDGE_PROTOCOL_VERSION,
		safeAreaBottom: options.viewport.safeAreaBottom,
		...(options.page === undefined ? {} : { page: options.page }),
		documentKey: options.documentKey,
	};

	let viewport = options.viewport;
	let navigation = options.navigation;
	let documentGeneration = 0;
	const backgroundSession = {};
	let currentPage = options.page;
	let pendingDocument: undefined | { readonly key: string; readonly page: ClientPageContext };
	let mode = options.theme.resolvedMode;
	let locale = options.locale;
	let interestIds = new Set<string>();
	let state: PluginBridgeState = "ready";
	const listeners = new AbortController();
	const pending = new Map<string, PendingRequest>();
	const flushes = new Map<string, (flushed: boolean) => void>();
	let nextFlushId = 0;
	let needsFlush = false;
	const captures = new Map<string, (outcome: Effect.Effect<Blob, PreviewCaptureError>) => void>();
	let nextCaptureId = 0;
	let interest: undefined | EntityWatchSubscription;
	let overlayCount = 0;
	let nextOverlayRequestId = 0;
	let overlayDismiss:
		undefined | { readonly requestId: string; readonly cancelTimeout: () => void };
	const timer = window.setTimeout(() => fail(), options.timeoutMs ?? HANDSHAKE_TIMEOUT_MS);

	function finish(next: "failed" | "disposed", notify: boolean) {
		if (state === "closing" || state === "failed" || state === "disposed") {
			return;
		}
		state = "closing";
		for (const complete of flushes.values()) {
			complete(false);
		}
		flushes.clear();
		for (const complete of captures.values()) {
			complete(Effect.fail(previewCaptureFailed()));
		}
		captures.clear();
		try {
			interest?.dispose();
		} catch {
			/* Interest transport is best effort. */
		}
		interest = undefined;
		interestIds.clear();
		window.clearTimeout(timer);
		if (overlayDismiss !== undefined) {
			overlayDismiss.cancelTimeout();
			overlayDismiss = undefined;
		}
		overlayCount = 0;
		options.onOverlayState(0);
		if (notify) {
			try {
				port.postMessage({ reason: next, type: "lifecycle-close" });
			} catch {
				// The transport is already unavailable.
			}
		}
		listeners.abort();
		for (const { fiber } of pending.values()) {
			Effect.runFork(Fiber.interrupt(fiber));
		}
		pending.clear();
		port.close();
		state = next;
	}

	function close() {
		finish("disposed", true);
	}

	function fail(notify = true) {
		if (state === "closing" || state === "failed" || state === "disposed") {
			return;
		}
		finish("failed", notify);
		options.onFailure();
	}

	function post(message: unknown) {
		try {
			port.postMessage(message);
		} catch {
			fail();
		}
	}

	function sendTheme(next: PluginThemeSnapshot) {
		mode = next.resolvedMode;
		if (state !== "active") {
			return;
		}
		post({ mode, type: "theme" } satisfies PluginBridgeTheme);
	}

	function sendLocale(next: PluginBridgeLocaleState) {
		locale = next;
		if (state !== "active") {
			return;
		}
		post({ ...locale, type: "locale" } satisfies PluginBridgeLocale);
	}

	function sendViewport(next: PluginBridgeViewportInsets) {
		if (
			viewport.safeAreaTop === next.safeAreaTop &&
			viewport.safeAreaBottom === next.safeAreaBottom
		) {
			return;
		}
		viewport = next;
		if (state !== "active") {
			return;
		}
		post({ ...viewport, type: "viewport" } satisfies PluginBridgeViewport);
	}

	function sendLocation(next: PluginBridgeNavigationState) {
		navigation = next;
		if (state !== "active") {
			return;
		}
		post({ ...navigation, type: "location" } satisfies PluginBridgeLocation);
	}

	function sendDocument(
		nextDocumentKey: string,
		page: ClientPageContext,
		next: PluginBridgeNavigationState,
	) {
		navigation = next;
		currentPage = page;
		pendingDocument = { page, key: nextDocumentKey };
		if (state !== "active") {
			return;
		}
		interest?.dispose();
		interest = undefined;
		interestIds.clear();
		for (const { fiber } of pending.values()) {
			Effect.runFork(Fiber.interrupt(fiber));
		}
		pending.clear();
		overlayDismiss?.cancelTimeout();
		overlayDismiss = undefined;
		overlayCount = 0;
		options.onOverlayState(0);
		options.onPageShortcuts([]);
		documentGeneration += 1;
		post({
			page,
			type: "document",
			documentKey: nextDocumentKey,
			navigation: { ...next, type: "location" },
		} satisfies PluginBridgeDocument);
		pendingDocument = undefined;
	}

	function sendPageRefresh() {
		if (state === "active") {
			post({ type: "page-refresh" } satisfies PluginBridgePageRefresh);
		}
	}
	function requestFlush(): Effect.Effect<boolean> {
		return Effect.callback<boolean>((resume) => {
			if (!needsFlush) {
				resume(Effect.succeed(true));
				return Effect.void;
			}
			if (state !== "active") {
				resume(Effect.succeed(false));
				return Effect.void;
			}
			const requestId = `flush-${++nextFlushId}`;
			flushes.set(requestId, (flushed) => {
				resume(Effect.succeed(flushed));
			});
			post({ requestId, type: "flush-request" });
			return Effect.sync(() => {
				flushes.delete(requestId);
			});
		}).pipe(Effect.timeoutOption("5 seconds"), Effect.map(Option.getOrElse(() => false)));
	}

	function requestCapture(): Effect.Effect<Blob, PreviewCaptureError> {
		return Effect.callback<Blob, PreviewCaptureError>((resume) => {
			if (state !== "active") {
				resume(Effect.fail(previewCaptureFailed()));
				return Effect.void;
			}
			const requestId = `capture-${++nextCaptureId}`;
			captures.set(requestId, resume);
			post({ requestId, type: "capture" } satisfies PluginBridgeCapture);
			return Effect.sync(() => {
				captures.delete(requestId);
			});
		}).pipe(
			Effect.timeoutOrElse({
				duration: CAPTURE_TIMEOUT,
				orElse: () => Effect.fail(previewCaptureFailed()),
			}),
		);
	}

	function handleCaptureResult(result: PluginBridgeCaptureResult) {
		const complete = captures.get(result.requestId);
		captures.delete(result.requestId);
		if (result.outcome === "success") {
			complete?.(
				result.image.type === "image/png" && result.image.size <= CAPTURE_SOURCE_MAX_BYTES
					? Effect.succeed(result.image)
					: Effect.fail(previewCaptureFailed()),
			);
			return;
		}
		const namespaces =
			currentPage === undefined
				? new Set([KERNEL_NAMESPACE])
				: bridgeCatalogNamespaces(currentPage.contributors);
		complete?.(
			Effect.fail(
				isDisplayTextAllowed(result.reason, namespaces)
					? new PreviewCaptureError({ reason: result.reason })
					: previewCaptureFailed(),
			),
		);
	}

	function sendShortcut(shortcut: PageShortcutKey) {
		if (state === "active") {
			post({ shortcut, type: "page-shortcut-press" } satisfies PluginBridgePageShortcutPress);
		}
	}

	function requestOverlayDismiss() {
		if (overlayDismiss !== undefined) {
			return true;
		}
		if (state !== "active" || overlayCount === 0) {
			return false;
		}
		nextOverlayRequestId += 1;
		const requestId = `overlay-${nextOverlayRequestId}`;
		const cancelTimeout =
			options.scheduleOverlayDismissTimeout?.(() => fail()) ??
			(() => {
				const dismissTimer = window.setTimeout(() => fail(), OVERLAY_DISMISS_TIMEOUT_MS);
				return () => window.clearTimeout(dismissTimer);
			})();
		overlayDismiss = { requestId, cancelTimeout };
		post({ requestId, type: "dismiss-overlay" } satisfies PluginBridgeDismissOverlay);
		return true;
	}

	function handleOverlayState(request: PluginBridgeOverlayState) {
		overlayCount = request.count;
		options.onOverlayState(request.count);
	}

	function handleOverlayDismissResult(result: PluginBridgeDismissOverlayResult) {
		if (overlayDismiss?.requestId !== result.requestId) {
			return;
		}
		overlayDismiss.cancelTimeout();
		overlayDismiss = undefined;
	}

	function handleLifecycleClose(reason: "failed" | "disposed") {
		if (reason === "failed") {
			fail(false);
		} else {
			finish("disposed", false);
			options.onFailure();
		}
	}

	function reportDiagnostic(type: PendingRequest["type"], requestId: string, cause: unknown) {
		options.onDiagnostic({ type, cause, requestId });
	}

	function outgoingResult(type: PendingRequest["type"], requestId: string, outcome: object) {
		const failure = "outcome" in outcome && outcome.outcome === "failure";
		const resultType =
			type === "background-operation" ? "background-operation-accepted" : `${type}-result`;
		let decoded = decodeHostMessage({ ...outcome, requestId, type: resultType });
		if (Result.isFailure(decoded)) {
			reportDiagnostic(type, requestId, decoded.failure);
			let reason: string;
			if (type === "external-link") {
				reason = "link-open-failed";
			} else if (
				failure ||
				type === "device-storage" ||
				type === "ryotql" ||
				type === "user-settings" ||
				type === "account" ||
				type === "enrichment"
			) {
				reason = "transport";
			} else {
				reason = "malformed-result";
			}
			decoded = decodeHostMessage({ reason, requestId, type: resultType, outcome: "failure" });
		}
		if (Result.isFailure(decoded)) {
			throw new Error("Invalid bridge failure outcome");
		}
		const encoded = encodeHostMessage(decoded.success);
		if (Result.isFailure(encoded)) {
			throw new Error("Invalid encoded bridge outcome");
		}
		return encoded.success;
	}

	function runRequest<Outcome extends object>(
		requestId: string,
		type: PendingRequest["type"],
		operation: () => Effect.Effect<Outcome>,
		delivered?: (posted: boolean) => void,
	) {
		const failure = {
			outcome: "failure",
			reason: type === "external-link" ? "link-open-failed" : "transport",
		};
		if (pending.has(requestId)) {
			return;
		}
		if (pending.size >= CLIENT_BRIDGE_MAX_PENDING_REQUESTS) {
			fail();
			return;
		}
		const fiber = Effect.runFork(
			(type === "external-link" ? Effect.void : Effect.yieldNow).pipe(
				Effect.flatMap(operation),
				Effect.catchCause((cause) =>
					Cause.hasInterrupts(cause)
						? Effect.interrupt
						: Effect.sync(() => {
								reportDiagnostic(type, requestId, cause);
								return failure;
							}),
				),
				Effect.tap(() => (type === "external-link" ? Effect.yieldNow : Effect.void)),
				Effect.tap((outcome) =>
					Effect.sync(() => {
						if (state !== "active" || pending.get(requestId)?.fiber !== fiber) {
							delivered?.(false);
							return;
						}
						try {
							let message;
							try {
								message = outgoingResult(type, requestId, outcome);
							} catch (cause) {
								reportDiagnostic(type, requestId, cause);
								message = outgoingResult(type, requestId, failure);
							}
							port.postMessage(message);
							pending.delete(requestId);
						} catch {
							delivered?.(false);
							fail();
							return;
						}
						delivered?.(true);
					}),
				),
				Effect.onInterrupt(() => Effect.sync(() => delivered?.(false))),
			),
		);
		pending.set(requestId, { type, fiber });
	}

	function handleOperation(request: PluginBridgeOperationRequest) {
		runRequest(request.requestId, "operation", () =>
			options.onOperation({
				input: request.input,
				packageId: request.packageId,
				operationSlug: request.operationSlug,
				...(request.idempotencyKey === undefined ? {} : { idempotencyKey: request.idempotencyKey }),
				...(request.submittedAt === undefined ? {} : { submittedAt: request.submittedAt }),
			}),
		);
	}

	function sendBackgroundSettled(
		acceptedGeneration: number,
		submissionId: string,
		outcome: BackgroundSubmissionOutcome,
	) {
		if (state !== "active" || documentGeneration !== acceptedGeneration) {
			return;
		}
		const decoded = decodeHostMessage({
			outcome,
			submissionId,
			type: "background-operation-settled",
		} satisfies PluginBridgeBackgroundOperationSettled);
		if (Result.isFailure(decoded)) {
			reportDiagnostic("background-operation", submissionId, decoded.failure);
			return;
		}
		const encoded = encodeHostMessage(decoded.success);
		if (Result.isSuccess(encoded)) {
			post(encoded.success);
		}
	}

	function handleBackgroundOperation(request: PluginBridgeBackgroundOperationRequest) {
		const { requestId, type: _type, ...capabilityRequest } = request;
		const acceptedGeneration = documentGeneration;
		let reservation: undefined | BackgroundSubmissionReservation;
		runRequest(
			requestId,
			"background-operation",
			() =>
				options
					.onBackgroundOperation(capabilityRequest, {
						session: backgroundSession,
						settle: (submissionId, outcome) =>
							sendBackgroundSettled(acceptedGeneration, submissionId, outcome),
					})
					.pipe(
						Effect.map((acceptance) => {
							if (acceptance.outcome === "failure") {
								return acceptance;
							}
							reservation = acceptance.reservation;
							return {
								outcome: "success",
								submissionId: acceptance.reservation.submissionId,
							} as const;
						}),
					),
			(posted) => {
				const accepted = reservation;
				reservation = undefined;
				if (posted) {
					accepted?.start();
				} else {
					accepted?.cancel();
				}
			},
		);
	}

	function handleDeviceStorage(request: PluginBridgeDeviceStorageRequest) {
		const capabilityRequest: DeviceStorageRequest =
			request.action === "set"
				? {
						key: request.key,
						value: request.value,
						action: request.action,
						pluginId: request.pluginId,
					}
				: { key: request.key, action: request.action, pluginId: request.pluginId };
		runRequest(request.requestId, "device-storage", () =>
			options.onDeviceStorage(capabilityRequest),
		);
	}

	function handleUserSettings(request: PluginBridgeUserSettingsRequest) {
		runRequest(request.requestId, "user-settings", () =>
			options.onUserSettings({ pluginId: request.pluginId }),
		);
	}

	function handleEnrichment(request: PluginBridgeEnrichmentRequest) {
		runRequest(request.requestId, "enrichment", () =>
			options.onEnrichment({
				action: request.action,
				pluginId: request.pluginId,
				entityId: request.entityId,
				operation: request.operation,
			}),
		);
	}

	function handleCollection(request: PluginBridgeCollectionRequest) {
		const { requestId, type: _type, ...capabilityRequest } = request;
		runRequest(requestId, "collection", () => options.onCollection(capabilityRequest));
	}

	function handleCalendarSourceVisibility(request: PluginBridgeCalendarSourceVisibilityRequest) {
		const { requestId, type: _type, ...capabilityRequest } = request;
		runRequest(requestId, "calendar-source-visibility", () =>
			options.onCalendarSourceVisibility(capabilityRequest),
		);
	}

	function handleEntitySave(request: PluginBridgeEntitySaveRequest) {
		const { requestId, type: _type, ...capabilityRequest }: PluginBridgeEntitySaveRequest = request;
		runRequest(requestId, "entity-editor-save", () => options.onEntitySave(capabilityRequest));
	}

	function handleUpload(request: PluginBridgeUploadRequest) {
		const { requestId, type: _type, ...capabilityRequest }: PluginBridgeUploadRequest = request;
		runRequest(requestId, "upload", () => options.onUpload(capabilityRequest));
	}

	function handleAssets(request: PluginBridgeAssetRequest) {
		runRequest(request.requestId, "asset", () => options.onAssets({ assets: request.assets }));
	}

	function handleRyotQL(message: PluginBridgeRyotQLRequest) {
		runRequest(message.requestId, "ryotql", (): Effect.Effect<PluginRyotQLOutcome> => {
			const { source } = message.request;
			const target = currentPage?.target;
			const failed = Effect.succeed({ outcome: "failure", reason: "query-failed" } as const);
			if (target?.kind === "publication") {
				const route = target.route;
				let query: null | string = null;
				if (route === null && source.kind === "kernel") {
					query = source.query;
				} else if (
					route !== null &&
					source.kind === "plugin" &&
					source.scope === route.scope &&
					source.packageId === route.packageId
				) {
					query = source.query;
				}
				if (query === null) {
					return failed;
				}
				if (message.action === "describe") {
					const { source: _source, ...values } = message.request;
					return options.onRyotQL({
						request: { ...values, query },
						action: "publication-describe",
					});
				}
				const { source: _source, ...values } = message.request;
				return options.onRyotQL({ action: "publication-execute", request: { ...values, query } });
			}
			if (
				source.kind === "kernel" ||
				(target?.kind === "plugin-draft" && source.kind !== "inline" && source.kind !== "plugin")
			) {
				return failed;
			}
			return message.action === "describe"
				? options.onRyotQL({ action: "describe", request: { ...message.request, source } })
				: options.onRyotQL({ action: "execute", request: { ...message.request, source } });
		});
	}

	function handleRyotQLCancel(request: PluginBridgeRyotQLCancel) {
		const current = pending.get(request.requestId);
		if (current?.type !== "ryotql" || !pending.delete(request.requestId)) {
			return;
		}
		Effect.runFork(Fiber.interrupt(current.fiber));
	}

	function handleAssetCancel(request: PluginBridgeAssetCancel) {
		const current = pending.get(request.requestId);
		if (current?.type !== "asset" || !pending.delete(request.requestId)) {
			return;
		}
		Effect.runFork(Fiber.interrupt(current.fiber));
	}

	function openHostScreen(
		requestId: string,
		type: HostScreenType,
		open: () => Effect.Effect<{ readonly kind: string }>,
	) {
		if (currentPage?.target.kind === "plugin-draft") {
			runRequest(requestId, type, () =>
				Effect.succeed({
					outcome: "success",
					value: { kind: type === "share-publication-screen" ? "closed" : "cancelled" },
				}),
			);
			return;
		}
		const busy = [...pending.values()].some((request) => hostScreenTypes.has(request.type));
		runRequest(requestId, type, () =>
			(busy ? Effect.succeed({ kind: "cancelled" }) : open()).pipe(
				Effect.map((value) => ({ value, outcome: "success" })),
			),
		);
	}

	function handleHostScreenCancel(type: HostScreenType, requestId: string) {
		const current = pending.get(requestId);
		if (current?.type !== type || !pending.delete(requestId)) {
			return;
		}
		Effect.runFork(Fiber.interrupt(current.fiber));
	}

	port.addEventListener(
		"message",
		(event) => {
			if (state === "active") {
				const decoded = decodeClientMessage(event.data);
				if (Result.isFailure(decoded)) {
					const externalLink = decodeExternalLinkEnvelope(event.data);
					if (Result.isSuccess(externalLink)) {
						runRequest(externalLink.success.requestId, "external-link", () =>
							Effect.succeed({ outcome: "failure", reason: "invalid-request" }),
						);
						return;
					}
					fail();
					return;
				}
				Match.value(decoded.success)
					.pipe(
						Match.when({ type: "persistence-state" }, ({ enabled }) => {
							needsFlush = enabled;
						}),
						Match.when({ type: "flush-result" }, ({ flushed, requestId }) => {
							const complete = flushes.get(requestId);
							flushes.delete(requestId);
							complete?.(flushed);
						}),
						Match.when({ type: "device-request" }, ({ requestId, type: _type, ...request }) =>
							runRequest(requestId, "device", () => options.onDevice(request)),
						),
						Match.when(
							{ type: "ios-live-activity-request" },
							({ requestId, type: _type, ...request }) =>
								runRequest(
									requestId,
									"ios-live-activity",
									(): Effect.Effect<PluginIosLiveActivityOutcome> =>
										options.onIosLiveActivity(request),
								),
						),
						Match.when({ type: "entity-watches" }, ({ visible, foreground }) => {
							const declaration = { visible, foreground };
							interestIds = new Set([...declaration.foreground, ...declaration.visible]);
							try {
								if (interest) {
									interest.update(declaration);
								} else {
									interest = options.watchEntities(declaration, (update) => {
										if (state === "active" && interestIds.has(update.entityId)) {
											post({ ...update, type: "entity-updated" });
										}
									});
								}
							} catch {
								/* Interest transport must not fail the document. */
							}
						}),
						Match.when({ type: "asset-cancel" }, (request) => handleAssetCancel(request)),
						Match.when({ type: "pick-entity-screen-cancel" }, ({ requestId }) =>
							handleHostScreenCancel("pick-entity-screen", requestId),
						),
						Match.when({ type: "edit-collection-screen-cancel" }, ({ requestId }) =>
							handleHostScreenCancel("edit-collection-screen", requestId),
						),
						Match.when({ type: "add-to-collection-screen-cancel" }, ({ requestId }) =>
							handleHostScreenCancel("add-to-collection-screen", requestId),
						),
						Match.when({ type: "manage-reminders-screen-cancel" }, ({ requestId }) =>
							handleHostScreenCancel("manage-reminders-screen", requestId),
						),
						Match.when({ type: "manage-collection-reviews-screen-cancel" }, ({ requestId }) =>
							handleHostScreenCancel("manage-collection-reviews-screen", requestId),
						),
						Match.when({ type: "share-publication-screen-cancel" }, ({ requestId }) =>
							handleHostScreenCancel("share-publication-screen", requestId),
						),
						Match.when({ type: "asset-request" }, (request) => handleAssets(request)),
						Match.when({ type: "navigate-back" }, () => {
							if (!requestOverlayDismiss()) {
								options.onNavigateBack();
							}
						}),
						Match.when({ type: "overlay-state" }, (request) => handleOverlayState(request)),
						Match.when({ type: "dismiss-overlay-result" }, (result) =>
							handleOverlayDismissResult(result),
						),
						Match.when({ type: "open-drawer" }, () => options.onOpenDrawer()),
						Match.when({ type: "kernel-shortcut" }, ({ shortcut }) =>
							options.onKernelShortcut(shortcut),
						),
						Match.when({ type: "page-shortcuts" }, ({ shortcuts }) =>
							options.onPageShortcuts([...new Set(shortcuts.filter(isPageShortcut))].sort()),
						),
						Match.when({ type: "screen-state" }, ({ key, index, hasPreviousScreen }) => {
							if (index === navigation.index && key === navigation.key) {
								options.onScreenState({ key, index, hasPreviousScreen });
							}
						}),
					)
					.pipe(
						Match.when({ type: "header" }, (request) => options.onHeader(request)),
						Match.when({ type: "navigate" }, (request) => options.onNavigate(request)),
						Match.when({ type: "page-search" }, (request) => options.onPageSearch(request)),
						Match.when({ type: "pick-entity-screen" }, (request) =>
							openHostScreen(request.requestId, "pick-entity-screen", () =>
								options.onPickEntity(request),
							),
						),
						Match.when(
							{ type: "edit-collection-screen" },
							({ requestId, type: _type, ...request }) =>
								openHostScreen(requestId, "edit-collection-screen", () =>
									options.onEditCollection(request),
								),
						),
						Match.when(
							{ type: "add-to-collection-screen" },
							({ requestId, type: _type, ...request }) =>
								openHostScreen(requestId, "add-to-collection-screen", () =>
									options.onAddToCollection(request),
								),
						),
						Match.when(
							{ type: "manage-reminders-screen" },
							({ requestId, type: _type, ...request }) =>
								openHostScreen(requestId, "manage-reminders-screen", () =>
									options.onManageReminders(request),
								),
						),
						Match.when(
							{ type: "manage-collection-reviews-screen" },
							({ requestId, type: _type, ...request }) =>
								openHostScreen(requestId, "manage-collection-reviews-screen", () =>
									options.onManageCollectionReviews(request),
								),
						),
						Match.when(
							{ type: "share-publication-screen" },
							({ requestId, type: _type, ...request }) =>
								openHostScreen(requestId, "share-publication-screen", () =>
									options.onSharePublication(request),
								),
						),
						Match.when({ type: "lifecycle-close" }, ({ reason }) => handleLifecycleClose(reason)),
						Match.when({ type: "ryotql-cancel" }, (request) => handleRyotQLCancel(request)),
						Match.when({ type: "ryotql-request" }, (request) => handleRyotQL(request)),
						Match.when({ type: "operation-request" }, (request) => handleOperation(request)),
						Match.when({ type: "background-operation-request" }, (request) =>
							handleBackgroundOperation(request),
						),
						Match.when({ type: "collection-request" }, (request) => handleCollection(request)),
						Match.when({ type: "calendar-source-visibility-request" }, (request) =>
							handleCalendarSourceVisibility(request),
						),
						Match.when({ type: "entity-editor-save-request" }, (request) =>
							handleEntitySave(request),
						),
						Match.when({ type: "upload-request" }, (request) => handleUpload(request)),
					)
					.pipe(
						Match.when({ type: "external-link-request" }, (request) =>
							runRequest(request.requestId, "external-link", () =>
								options.onExternalLink({ url: request.url }),
							),
						),
						Match.when({ type: "device-storage-request" }, (request) =>
							handleDeviceStorage(request),
						),
						Match.when({ type: "user-settings-request" }, (request) => handleUserSettings(request)),
						Match.when({ type: "account-request" }, (request) =>
							runRequest(request.requestId, "account", () => options.onAccount()),
						),
						Match.when({ type: "enrichment-request" }, (request) => handleEnrichment(request)),
						Match.when({ type: "capture-result" }, (result) => handleCaptureResult(result)),
						Match.when({ type: "change-collection-members-screen-cancel" }, ({ requestId }) =>
							handleHostScreenCancel("change-collection-members-screen", requestId),
						),
						Match.when(
							{ type: "change-collection-members-screen" },
							({ requestId, type: _type, ...request }) =>
								openHostScreen(requestId, "change-collection-members-screen", () =>
									options.onChangeCollectionMembers(request),
								),
						),
						Match.exhaustive,
					);
				return;
			}
			const lifecycleClose = decodeLifecycleClose(event.data);
			if (Result.isSuccess(lifecycleClose)) {
				handleLifecycleClose(lifecycleClose.success.reason);
				return;
			}
			const decoded = decodeReady(event.data);
			if (Result.isFailure(decoded) || !isExpectedReady(decoded.success, init)) {
				fail();
				return;
			}
			state = "active";
			window.clearTimeout(timer);
			if (pendingDocument) {
				const { key, page } = pendingDocument;
				pendingDocument = undefined;
				documentGeneration += 1;
				post({
					page,
					documentKey: key,
					type: "document",
					navigation: { ...navigation, type: "location" },
				} satisfies PluginBridgeDocument);
			} else {
				post({ ...navigation, type: "location" } satisfies PluginBridgeLocation);
			}
			if (mode !== init.mode) {
				post({ mode, type: "theme" } satisfies PluginBridgeTheme);
			}
			if (locale !== options.locale) {
				post({ ...locale, type: "locale" } satisfies PluginBridgeLocale);
			}
			if (
				viewport.safeAreaTop !== init.safeAreaTop ||
				viewport.safeAreaBottom !== init.safeAreaBottom
			) {
				post({ ...viewport, type: "viewport" } satisfies PluginBridgeViewport);
			}
			options.onReady();
		},
		{ signal: listeners.signal },
	);
	port.addEventListener("messageerror", () => fail(), { signal: listeners.signal });
	port.start();
	post(init);

	return {
		close,
		sendTheme,
		sendLocale,
		requestFlush,
		sendShortcut,
		sendLocation,
		sendDocument,
		sendViewport,
		requestCapture,
		sendPageRefresh,
		requestOverlayDismiss,
	};
}
