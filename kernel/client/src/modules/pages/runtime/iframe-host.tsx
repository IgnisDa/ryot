import type { ClientCompositionDocument } from "@ryot-io/contract/modules/pages/schemas";
import { KERNEL_NAMESPACE } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	CLIENT_BRIDGE_BOOTSTRAP,
	PluginBridgeBootstrapProof,
} from "@ryot-io/plugin-client-contract";
import type {
	PageShortcutKey,
	PluginBridgeInlineBox,
	PluginOperationOutcome,
	PluginOperationRequest,
} from "@ryot-io/plugin-client-contract";
import type { RyotClient } from "@ryot-io/plugin-client-sdk";
import {
	Button,
	EmptyState,
	ScreenFrame,
	StatusMessage,
	useShortcut,
} from "@ryot-io/plugin-ui-sdk";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import clsx from "clsx";
import { Effect, Result, Schema } from "effect";
import {
	type ReactNode,
	type RefObject,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";

import type { ServerOrigin } from "#/api/origin";
import { subscribeNativeResume } from "#/modules/entity-watches/transport";
import { HomeSectionsSkeleton } from "#/modules/home/sections-skeleton";
import { useI18nSnapshot } from "#/modules/i18n/provider";
import type { BackInterceptors } from "#/modules/navigation/back-interceptors";
import type { PluginOperationDispatchOutcome } from "#/modules/pages/bridge/operations";
import {
	bridgeCatalogNamespaces,
	bridgeLocaleState,
	isDisplayTextAllowed,
	openPluginBridge,
	type PluginBridgeHostHandlers,
	type PluginBridgeSession,
	servedCatalogRegistry,
} from "#/modules/pages/bridge/session";
import { type PreviewCapture, previewCaptureFailed } from "#/modules/pages/capture/service";
import { renderClientDocument } from "#/modules/pages/documents/srcdoc";
import { ClientPageLoading } from "#/modules/pages/loading";
import type { PageHeaderPublication, PageScreenReadiness } from "#/modules/shell/page-presentation";
import { useSafeAreaInsets } from "#/modules/shell/safe-area";
import type { ThemeStore } from "#/modules/theme/store";

const PLUGIN_BACK_SETTLE_MS = 500;
/** Past this a slow connection is likelier than anything else, so the wait is explained but goes on. */
const SLOW_START_MS = 15_000;
/** Long enough for a closing overlay to finish its transition before its frame shrinks. */
const OVERLAY_EXIT_MS = 200;
const decodeBootstrapProof = Schema.decodeUnknownResult(PluginBridgeBootstrapProof);

const afterFlush = (
	session: undefined | PluginBridgeSession,
	act: (flushed: boolean) => void,
	signal?: AbortSignal,
) =>
	Effect.runFork(
		(session?.requestFlush() ?? Effect.succeed(true)).pipe(
			Effect.tap((flushed) => Effect.sync(() => act(flushed))),
		),
		{ signal },
	);

/** Where the inline frame's space sits in the window, and which part its scroll area shows. */
const inlineBoxOf = (space: HTMLElement): Omit<PluginBridgeInlineBox, "height"> => {
	const { top, left, width } = space.getBoundingClientRect();
	let visibleTop = 0;
	let visibleBottom = window.innerHeight;
	for (let parent = space.parentElement; parent !== null; parent = parent.parentElement) {
		if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) {
			const bounds = parent.getBoundingClientRect();
			const header = parent.querySelector('[data-scroll-obstruction="top"]');
			visibleTop = Math.max(visibleTop, bounds.top, header?.getBoundingClientRect().bottom ?? 0);
			visibleBottom = Math.min(visibleBottom, bounds.bottom);
		}
	}
	return { top, left, width, visibleTop, visibleBottom };
};

export function PluginChromeFrame(props: {
	readonly title: Text;
	readonly compact: boolean;
	readonly hideTitle?: true;
	readonly leading: ReactNode;
	readonly safeAreaTop: number;
	readonly children: ReactNode;
}) {
	const scrollRootRef = useRef<HTMLDivElement>(null);

	return (
		<div ref={scrollRootRef} className="ui-scroll-end h-full overflow-y-auto bg-bg">
			<ScreenFrame
				title={props.title}
				compact={props.compact}
				leading={props.leading}
				hideTitle={props.hideTitle}
				scrollRootRef={scrollRootRef}
				safeAreaTop={props.safeAreaTop}
			>
				{props.children}
			</ScreenFrame>
		</div>
	);
}

export function PageIframeHost(
	props: PluginBridgeHostHandlers & {
		readonly title: Text;
		readonly active: boolean;
		readonly inert?: boolean;
		readonly theme: ThemeStore;
		readonly recovery?: ReactNode;
		readonly serverUrl: ServerOrigin;
		readonly preservePicker?: boolean;
		readonly chromeLeading: ReactNode;
		readonly onReloadCurrent: () => void;
		readonly freshnessCheckRevision: number;
		readonly onReleaseResources: () => void;
		/** Inside a kernel screen: a preview that stays put, or inline content sized to its height. */
		readonly embedded?: "inline" | "preview";
		readonly backInterceptors: BackInterceptors;
		readonly chromeTriggerRef: RefObject<null | HTMLElement>;
		readonly onHeader: (header: PageHeaderPublication) => void;
		readonly mutationCompleted: RyotClient["mutationCompleted"];
		readonly onCheckFreshness: () => Effect.Effect<boolean, Error>;
		readonly subscribeResume?: (resumed: () => void) => () => void;
		readonly onScreenState: (state: null | PageScreenReadiness) => void;
		readonly servedCatalogs?: Parameters<typeof servedCatalogRegistry>[1];
		readonly onLoadDocument: () => Effect.Effect<ClientCompositionDocument, Error>;
		readonly onFlushReady: (flush: undefined | (() => Effect.Effect<boolean>)) => void;
		readonly onCaptureReady?: undefined | ((capture: undefined | PreviewCapture) => void);
		readonly onInvokeOperation: (
			request: PluginOperationRequest,
		) => Effect.Effect<PluginOperationDispatchOutcome>;
	},
) {
	const { key, index, compact, leading, edgeBack, location } = props.navigation;
	const routePath = location.kind === "route" ? location.path : undefined;
	const entityId = location.kind === "entity" ? location.entityId : undefined;
	const routeSearch = location.kind === "route" ? location.search : undefined;
	const entitySchemaSlug = location.kind === "entity" ? location.entitySchemaSlug : undefined;
	const { subscribeResume, chromeTriggerRef } = props;
	const latest = useRef(props);
	const [srcDoc, setSrcDoc] = useState<string>();
	const frame = useRef<HTMLIFrameElement>(null);
	const backSettle = useRef<number>(undefined);
	const bridge = useRef<PluginBridgeSession>(undefined);
	const markCompositionStale = useRef<undefined | (() => void)>(undefined);
	const freshnessRevision = useRef(props.freshnessCheckRevision);
	const documentKey = useRef(props.documentKey);
	const mutationRevision = useRef(0);
	const refreshedMutationRevision = useRef(0);
	const [overlayCount, setOverlayCount] = useState(0);
	const [pageShortcuts, setPageShortcuts] = useState<readonly PageShortcutKey[]>([]);
	const [contentHeight, setContentHeight] = useState(0);
	const [updateAvailable, setUpdateAvailable] = useState(false);
	const updatePending = useRef(false);
	const [slow, setSlow] = useState(false);
	const [persistenceFailed, setPersistenceFailed] = useState(false);
	const [frameStatus, setFrameStatus] = useState<"ready" | "loading" | "handshake-failure">(
		"loading",
	);
	useLayoutEffect(() => {
		latest.current = props;
		updatePending.current = updateAvailable;
	});
	const { active, preservePicker, documentKey: currentDocumentKey } = props;
	const screenOwner = useRef({
		key,
		active,
		routePath,
		preservePicker,
		documentKey: currentDocumentKey,
	});
	useLayoutEffect(() => {
		const previous = screenOwner.current;
		if (
			previous.active === active &&
			previous.documentKey === currentDocumentKey &&
			previous.key === key &&
			previous.routePath === routePath &&
			previous.preservePicker === preservePicker
		) {
			return;
		}
		screenOwner.current = {
			key,
			active,
			routePath,
			preservePicker,
			documentKey: currentDocumentKey,
		};
		bridge.current?.cancelHostScreens(
			active && preservePicker === true && previous.documentKey === currentDocumentKey,
		);
	}, [active, currentDocumentKey, key, routePath, preservePicker]);
	const closeBridge = () => {
		latest.current.onReleaseResources();
		latest.current.onFlushReady(undefined);
		latest.current.onCaptureReady?.(undefined);
		bridge.current?.close();
		bridge.current = undefined;
		latest.current.onScreenState(null);
		setOverlayCount(0);
		setPageShortcuts([]);
		latest.current.onOverlayState({ count: 0, covering: 0 });
	};
	const retryDocument = () => {
		afterFlush(bridge.current, (flushed) => {
			setPersistenceFailed(!flushed);
			if (flushed) {
				latest.current.onReloadCurrent();
			}
		});
	};
	const failHandshake = useEffectEvent(() => {
		closeBridge();
		setFrameStatus("handshake-failure");
	});
	const releaseBridge = useEffectEvent(closeBridge);

	useEffect(() => {
		markCompositionStale.current = () => setUpdateAvailable(true);
		const onVisibilityChange = () => {
			if (document.visibilityState === "visible" && latest.current.active) {
				bridge.current?.sendPageRefresh();
			}
		};

		document.addEventListener("visibilitychange", onVisibilityChange);
		const releaseResume = (subscribeResume ?? subscribeNativeResume)(() => {
			if (latest.current.active) {
				bridge.current?.sendPageRefresh();
			}
		});
		return () => {
			releaseBridge();
			markCompositionStale.current = undefined;
			document.removeEventListener("visibilitychange", onVisibilityChange);
			releaseResume();
		};
	}, [subscribeResume]);

	useEffect(() => {
		if (freshnessRevision.current === props.freshnessCheckRevision) {
			return undefined;
		}
		freshnessRevision.current = props.freshnessCheckRevision;
		const checkedDocumentKey = props.documentKey;
		const controller = new AbortController();
		Effect.runFork(
			latest.current.onCheckFreshness().pipe(
				Effect.map((current) => {
					if (
						!controller.signal.aborted &&
						!current &&
						latest.current.documentKey === checkedDocumentKey
					) {
						setUpdateAvailable(true);
					}
				}),
				Effect.ignore,
			),
			{ signal: controller.signal },
		);
		return () => controller.abort();
	}, [props.freshnessCheckRevision, props.documentKey]);

	useEffect(() => {
		if (documentKey.current === props.documentKey) {
			return undefined;
		}
		const requestedKey = props.documentKey;
		const controller = new AbortController();
		afterFlush(
			bridge.current,
			(flushed) => {
				if (latest.current.documentKey !== requestedKey) {
					return;
				}
				setPersistenceFailed(!flushed);
				if (!flushed) {
					return;
				}
				documentKey.current = requestedKey;
				const current = latest.current;
				setUpdateAvailable(false);
				setOverlayCount(0);
				setPageShortcuts([]);
				current.onOverlayState({ count: 0, covering: 0 });
				current.onScreenState(null);
				current.onHeader({
					title: null,
					key: current.navigation.key,
					index: current.navigation.index,
				});
				if (current.page) {
					current.onReleaseResources();
					bridge.current?.sendDocument(current.documentKey, current.page, current.navigation);
				}
			},
			controller.signal,
		);
		return () => controller.abort();
	}, [props.documentKey]);

	const locationKey = JSON.stringify([
		key,
		index,
		compact,
		leading,
		edgeBack,
		entityId,
		routePath,
		routeSearch,
		entitySchemaSlug,
	]);
	const [bridgeLocation, setBridgeLocation] = useState({
		key: locationKey,
		navigation: props.navigation,
	});
	if (bridgeLocation.key !== locationKey) {
		setBridgeLocation({ key: locationKey, navigation: props.navigation });
	}
	const bridgeNavigation = bridgeLocation.navigation;
	useEffect(() => {
		if (!props.active) {
			return;
		}
		window.clearTimeout(backSettle.current);
		bridge.current?.sendLocation(bridgeNavigation);
	}, [props.active, bridgeNavigation]);

	const t = useT();
	const { locale, pluginCatalogs, registry: installedRegistry } = useI18nSnapshot();
	const { servedCatalogs } = props;
	const registry = useMemo(
		() =>
			servedCatalogs === undefined
				? installedRegistry
				: servedCatalogRegistry(installedRegistry, servedCatalogs),
		[servedCatalogs, installedRegistry],
	);
	const namespaces =
		props.page === undefined
			? new Set([KERNEL_NAMESPACE])
			: bridgeCatalogNamespaces(props.page.contributors);
	const namespacesKey = namespaces === undefined ? undefined : [...namespaces].sort().join("\n");
	const pluginCatalogsLoading = pluginCatalogs === "loading";
	const bridgeLocale = useMemo(
		() =>
			bridgeLocaleState(
				locale,
				registry,
				namespacesKey === undefined ? undefined : new Set(namespacesKey.split("\n")),
				pluginCatalogsLoading,
			),
		[locale, registry, namespacesKey, pluginCatalogsLoading],
	);
	const latestLocale = useRef(bridgeLocale);
	useEffect(() => {
		latestLocale.current = bridgeLocale;
		bridge.current?.sendLocale(bridgeLocale);
	}, [bridgeLocale]);

	useEffect(
		() =>
			props.theme.subscribe(() => {
				bridge.current?.sendTheme(props.theme.getSnapshot());
			}),
		[props.theme],
	);

	useEffect(() => {
		if (!props.active || overlayCount === 0) {
			return undefined;
		}
		return props.backInterceptors.register(() => bridge.current?.requestOverlayDismiss() ?? false, {
			priority: "iframe",
		});
	}, [overlayCount, props.active, props.backInterceptors]);

	const inline = props.embedded === "inline";
	const windowInsets = useSafeAreaInsets();
	const inlineSpace = useRef<HTMLDivElement>(null);
	const hasOverlay = inline && frameStatus === "ready" && overlayCount > 0;
	const [expanded, setExpanded] = useState(false);
	if (hasOverlay && !expanded) {
		setExpanded(true);
	}
	useEffect(() => {
		if (hasOverlay || !expanded) {
			return undefined;
		}
		const timeout = window.setTimeout(() => setExpanded(false), OVERLAY_EXIT_MS);
		return () => window.clearTimeout(timeout);
	}, [expanded, hasOverlay]);
	useLayoutEffect(() => {
		const space = inlineSpace.current;
		if (!expanded || space === null) {
			bridge.current?.sendViewport(props.viewport);
			return undefined;
		}
		const send = () =>
			bridge.current?.sendViewport({
				...windowInsets,
				inlineBox: { ...inlineBoxOf(space), height: contentHeight },
			});
		send();
		// Old WebViews have no popovers; there the fixed frame still covers what it can.
		if (
			typeof frame.current?.showPopover === "function" &&
			!frame.current.matches(":popover-open")
		) {
			frame.current.showPopover();
		}
		window.addEventListener("resize", send);
		return () => window.removeEventListener("resize", send);
	}, [expanded, contentHeight, windowInsets, props.viewport]);

	const { onCaptureReady } = props;
	useEffect(() => {
		const session = bridge.current;
		if (frameStatus === "ready" && session !== undefined) {
			onCaptureReady?.(() =>
				Effect.suspend(() =>
					latest.current.active &&
					documentKey.current === props.documentKey &&
					bridge.current === session
						? session.requestCapture()
						: Effect.fail(previewCaptureFailed()),
				),
			);
		}
	}, [frameStatus, onCaptureReady, props.documentKey]);

	useEffect(() => {
		const hint = () => {
			mutationRevision.current++;
			if (latest.current.active) {
				refreshedMutationRevision.current = mutationRevision.current;
				bridge.current?.sendPageRefresh();
			}
		};
		return props.mutationCompleted.subscribe({ hint, refresh: () => Effect.sync(hint) });
	}, [props.mutationCompleted]);
	useEffect(() => {
		if (props.active && refreshedMutationRevision.current !== mutationRevision.current) {
			refreshedMutationRevision.current = mutationRevision.current;
			bridge.current?.sendPageRefresh();
		}
	}, [props.active]);

	const connect = useEffectEvent((port: MessagePort) => {
		const connection: { failed: boolean; session?: PluginBridgeSession } = { failed: false };
		const canAct = () => latest.current.active && !latest.current.inert && !updatePending.current;
		const nextBridge = openPluginBridge({
			port,
			inline,
			handlers: latest,
			page: latest.current.page,
			locale: latestLocale.current,
			viewport: latest.current.viewport,
			navigation: latest.current.navigation,
			compositionHash: props.compositionHash,
			onReady: () => setFrameStatus("ready"),
			documentKey: latest.current.documentKey,
			theme: latest.current.theme.getSnapshot(),
			onFailure: () => {
				connection.failed = true;
				closeBridge();
				setFrameStatus("handshake-failure");
			},
			onContentHeight: (height) => {
				if (bridge.current === connection.session) {
					setContentHeight(height);
				}
			},
			onPageShortcuts: (shortcuts) => {
				if (bridge.current === connection.session) {
					setPageShortcuts(shortcuts);
				}
			},
			onScreenState: (state) => {
				if (bridge.current === connection.session) {
					latest.current.onScreenState(state);
				}
			},
			onDiagnostic: ({ type, cause, requestId }) =>
				Effect.runSync(Effect.logError("Plugin bridge request failed", { type, requestId }, cause)),
			onDevice: (request) =>
				!canAct()
					? Effect.succeed({ outcome: "success" as const, value: { status: "denied" as const } })
					: latest.current.onDevice(request),
			onOverlayState: (overlays) => {
				if (bridge.current === connection.session) {
					setOverlayCount(overlays.count);
					latest.current.onOverlayState(overlays);
				}
			},
			onIosLiveActivity: (request) =>
				!canAct()
					? Effect.succeed({ outcome: "success" as const, value: { status: "denied" as const } })
					: latest.current.onIosLiveActivity(request),
			onBackgroundOperation: (request, binding) =>
				!canAct()
					? Effect.succeed({ outcome: "failure", reason: "operation-failed" })
					: latest.current.onBackgroundOperation(request, binding),
			onNavigateBack: () => {
				latest.current.onNavigateBack();
				window.clearTimeout(backSettle.current);
				backSettle.current = window.setTimeout(
					() => bridge.current?.sendLocation(latest.current.navigation),
					PLUGIN_BACK_SETTLE_MS,
				);
			},
			onOperation: (request) =>
				latest.current.onInvokeOperation(request).pipe(
					Effect.map((outcome): PluginOperationOutcome => {
						if (outcome.outcome !== "stale-session") {
							return outcome;
						}
						if (bridge.current === connection.session) {
							markCompositionStale.current?.();
						}
						return { outcome: "failure", reason: "operation-failed" };
					}),
				),
			onHeader: (request) => {
				const current = latest.current.navigation;
				const title = request.header?.title ?? null;
				const allowedNamespaces =
					latest.current.page === undefined
						? new Set([KERNEL_NAMESPACE])
						: bridgeCatalogNamespaces(latest.current.page.contributors);
				if (
					request.index === current.index &&
					request.key === current.key &&
					(title === null || isDisplayTextAllowed(title, allowedNamespaces))
				) {
					latest.current.onHeader({ title, key: request.key, index: request.index });
				}
			},
			onHostScreen: (request) => {
				const accepted = latest.current;
				if (!canAct() || documentKey.current !== accepted.documentKey) {
					return Effect.succeed({ kind: "cancelled" });
				}
				return Effect.suspend(() => {
					const current = latest.current;
					return current.active &&
						current.documentKey === accepted.documentKey &&
						current.navigation.key === accepted.navigation.key
						? accepted.onHostScreen(request)
						: Effect.succeed({ kind: "cancelled" as const });
				}).pipe(
					Effect.tap((outcome) =>
						outcome.kind === "changed" ? accepted.mutationCompleted.refresh : Effect.void,
					),
				);
			},
		});
		if (!connection.failed) {
			connection.session = nextBridge;
			bridge.current = nextBridge;
			latest.current.onFlushReady(nextBridge.requestFlush);
		}
	});

	useLayoutEffect(() => {
		const controller = new AbortController();
		const nonce = createUuid();
		const offered = new Set<MessagePort>();
		const { serverUrl, compositionHash } = latest.current;
		const stop = () => {
			controller.abort();
			window.clearTimeout(timeout);
			window.removeEventListener("message", onOffer);
			for (const port of offered) {
				port.close();
			}
			offered.clear();
		};
		const fail = () => {
			stop();
			failHandshake();
		};
		const onOffer = (event: MessageEvent<unknown>) => {
			const source = frame.current?.contentWindow;
			if (!source || event.source !== source || event.data !== CLIENT_BRIDGE_BOOTSTRAP) {
				return;
			}
			if (event.origin !== "null" || event.ports.length !== 1) {
				for (const extra of event.ports) {
					extra.close();
				}
				return;
			}
			const [port] = event.ports;
			const discard = () => {
				port.removeEventListener("message", onProof);
				port.removeEventListener("messageerror", discard);
				offered.delete(port);
				port.close();
			};
			const onProof = ({ data }: MessageEvent<unknown>) => {
				const proof = decodeBootstrapProof(data);
				if (
					frame.current?.contentWindow !== source ||
					Result.isFailure(proof) ||
					proof.success.nonce !== nonce ||
					proof.success.composition.hash !== compositionHash
				) {
					discard();
					return;
				}
				offered.delete(port);
				stop();
				connect(port);
			};
			offered.add(port);
			const once = { once: true, signal: controller.signal };
			port.addEventListener("messageerror", discard, once);
			port.addEventListener("message", onProof, once);
			port.start();
		};
		const timeout = window.setTimeout(() => setSlow(true), SLOW_START_MS);
		window.addEventListener("message", onOffer);
		Effect.runFork(
			latest.current
				.onLoadDocument()
				.pipe(
					Effect.match({
						onFailure: fail,
						onSuccess: (document) => setSrcDoc(renderClientDocument(document, serverUrl, nonce)),
					}),
				),
			{ signal: controller.signal },
		);
		return stop;
	}, []);

	const chrome = { compact, leading: props.chromeLeading, safeAreaTop: props.viewport.safeAreaTop };
	if (frameStatus === "handshake-failure" && inline) {
		return (
			<StatusMessage
				tone="error"
				action={{ onClick: retryDocument, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.pages.host.inline-failed"))}
			</StatusMessage>
		);
	}
	if (frameStatus === "handshake-failure" && props.embedded) {
		return (
			<div role="alert">
				<p>{t(kernelMessage("client.pages.host.preview-failed"))}</p>
				<Button onClick={retryDocument}>{t(kernelMessage("common.action.try-again"))}</Button>
			</div>
		);
	}
	if (frameStatus === "handshake-failure") {
		return <PluginNotice {...chrome} onRetry={retryDocument} recovery={props.recovery} />;
	}

	return (
		<div
			ref={inlineSpace}
			className={clsx("relative w-full", !inline && "h-full")}
			style={expanded ? { height: contentHeight } : undefined}
		>
			{persistenceFailed && (
				<div className="absolute top-0 right-0 left-0 z-10 flex items-center justify-between gap-2 bg-surface px-4 py-2 text-body">
					<StatusMessage tone="error">
						{t(kernelMessage("client.pages.host.save-failed"))}
					</StatusMessage>
					<Button type="button" variant="secondary" onClick={retryDocument}>
						{t(kernelMessage("common.action.try-again"))}
					</Button>
				</div>
			)}
			{frameStatus === "ready" &&
				props.active &&
				props.inert !== true &&
				props.embedded === undefined &&
				!updateAvailable &&
				pageShortcuts.map((shortcut) => (
					<PageShortcut
						key={shortcut}
						shortcut={shortcut}
						onPress={() => bridge.current?.sendShortcut(shortcut)}
					/>
				))}
			{srcDoc === undefined ? null : (
				<iframe
					srcDoc={srcDoc}
					sandbox="allow-scripts"
					popover={expanded ? "manual" : undefined}
					inert={props.inert === true || updateAvailable}
					title={t(kernelMessage("client.pages.host.frame-title", { title: props.title }))}
					style={
						inline && !expanded
							? { height: frameStatus === "ready" ? contentHeight : 0 }
							: undefined
					}
					ref={(node) => {
						frame.current = node;
						if (props.active) {
							chromeTriggerRef.current = node;
						}
					}}
					className={clsx(
						"border-0",
						expanded
							? "fixed inset-0 m-0 block h-[calc(100dvh-var(--keyboard-inset,0px))] w-screen max-w-none bg-transparent p-0"
							: ["w-full", inline ? "block" : "h-full"],
						frameStatus === "ready" ? "animate-appear" : "invisible",
					)}
				/>
			)}
			{frameStatus === "ready" ? null : (
				<div className={inline ? undefined : "absolute inset-0"}>
					{props.embedded === undefined ? (
						<ClientPageLoading
							{...chrome}
							onRetry={slow ? retryDocument : undefined}
							title={t(kernelMessage("client.pages.host.opening", { title: props.title }))}
						/>
					) : (
						<EmbeddedFrameLoading inline={inline} onRetry={slow ? retryDocument : undefined} />
					)}
				</div>
			)}
			{updateAvailable && props.embedded === "preview" ? (
				<StatusMessage
					tone="pending"
					action={{
						onClick: props.onReloadCurrent,
						label: t(kernelMessage("common.action.reload")),
					}}
				>
					{t(kernelMessage("client.pages.host.preview-changed"))}
				</StatusMessage>
			) : null}
			{updateAvailable && inline ? (
				<StatusMessage
					tone="pending"
					action={{
						onClick: props.onReloadCurrent,
						label: t(kernelMessage("common.action.reload")),
					}}
				>
					{t(kernelMessage("client.pages.host.update-detail"))}
				</StatusMessage>
			) : null}
			{updateAvailable && !props.embedded ? (
				<div className="absolute inset-0">
					<PluginChromeFrame
						compact={compact}
						leading={props.chromeLeading}
						safeAreaTop={props.viewport.safeAreaTop}
						title={t(kernelMessage("client.pages.host.update-title"))}
					>
						<EmptyState
							description={
								<span role="status">{t(kernelMessage("client.pages.host.update-detail"))}</span>
							}
							action={
								<Button type="button" onClick={props.onReloadCurrent}>
									{t(kernelMessage("common.action.reload"))}
								</Button>
							}
						/>
					</PluginChromeFrame>
				</div>
			) : null}
		</div>
	);
}

function PageShortcut(props: { readonly onPress: () => void; readonly shortcut: PageShortcutKey }) {
	const press = useRef(props.onPress);
	useLayoutEffect(() => {
		press.current = props.onPress;
	});
	useShortcut(props.shortcut, () => press.current());
	return null;
}

function EmbeddedFrameLoading(props: {
	readonly inline: boolean;
	readonly onRetry: undefined | (() => void);
}) {
	const t = useT();
	if (props.onRetry) {
		return (
			<StatusMessage
				tone="pending"
				action={{ onClick: props.onRetry, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.pages.loading.slow"))}
			</StatusMessage>
		);
	}
	return props.inline ? (
		<div role="status">
			<span className="sr-only">{t(kernelMessage("client.pages.host.inline-loading"))}</span>
			<HomeSectionsSkeleton />
		</div>
	) : (
		<StatusMessage tone="pending">{t(kernelMessage("client.pages.preview.loading"))}</StatusMessage>
	);
}

function PluginNotice(props: {
	readonly compact: boolean;
	readonly leading: ReactNode;
	readonly safeAreaTop: number;
	readonly recovery: ReactNode;
	readonly onRetry: () => void;
}) {
	const t = useT();
	return (
		<div className="h-full">
			<PluginChromeFrame
				compact={props.compact}
				leading={props.leading}
				safeAreaTop={props.safeAreaTop}
				title={t(kernelMessage("client.pages.host.unavailable-title"))}
			>
				<EmptyState
					tone="danger"
					description={t(kernelMessage("client.pages.host.unavailable-detail"))}
					action={
						<div className="grid justify-items-center gap-6">
							<Button type="button" variant="secondary" onClick={props.onRetry}>
								{t(kernelMessage("common.action.try-again"))}
							</Button>
							{props.recovery}
						</div>
					}
				/>
			</PluginChromeFrame>
		</div>
	);
}
