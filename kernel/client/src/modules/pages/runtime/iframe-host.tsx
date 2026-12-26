import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { PageShortcutKey } from "@ryot-io/plugin-client-contract";
import { Button, EmptyState, ScreenFrame } from "@ryot-io/plugin-ui-sdk";
import clsx from "clsx";
import { Effect } from "effect";
import {
	type ReactNode,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";

import type { PluginBridgeSession } from "#/modules/pages/bridge/session";
import { previewCaptureFailed } from "#/modules/pages/capture/service";
import { ClientPageLoading } from "#/modules/pages/loading";
import { openHostBridge } from "#/modules/pages/runtime/iframe-host-bridge";
import { useFrameDocument } from "#/modules/pages/runtime/iframe-host-document";
import { useInlineExpansion } from "#/modules/pages/runtime/iframe-host-inline";
import { useBridgeLocale } from "#/modules/pages/runtime/iframe-host-locale";
import type { PageIframeHostProps } from "#/modules/pages/runtime/iframe-host-props";
import { usePageRefresh } from "#/modules/pages/runtime/iframe-host-refresh";
import {
	EmbeddedFrameFailure,
	EmbeddedFrameLoading,
	EmbeddedFrameUpdate,
	PageShortcut,
	SaveFailure,
} from "#/modules/pages/runtime/iframe-host-states";

const PLUGIN_BACK_SETTLE_MS = 500;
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

export function PageIframeHost(props: PageIframeHostProps) {
	const { key, index, compact, leading, edgeBack, location } = props.navigation;
	const routePath = location.kind === "route" ? location.path : undefined;
	const entityId = location.kind === "entity" ? location.entityId : undefined;
	const routeSearch = location.kind === "route" ? location.search : undefined;
	const entitySchemaSlug = location.kind === "entity" ? location.entitySchemaSlug : undefined;
	const { chromeTriggerRef } = props;
	const latest = useRef(props);
	const frame = useRef<HTMLIFrameElement>(null);
	const backSettle = useRef<number>(undefined);
	const bridge = useRef<PluginBridgeSession>(undefined);
	const freshnessRevision = useRef(props.freshnessCheckRevision);
	const documentKey = useRef(props.documentKey);
	const [overlayCount, setOverlayCount] = useState(0);
	const [pageShortcuts, setPageShortcuts] = useState<readonly PageShortcutKey[]>([]);
	const [contentHeight, setContentHeight] = useState(0);
	const [updateAvailable, setUpdateAvailable] = useState(false);
	const updatePending = useRef(false);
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
	const failHandshake = () => {
		closeBridge();
		setFrameStatus("handshake-failure");
	};
	const releaseBridge = useEffectEvent(closeBridge);
	useEffect(() => () => releaseBridge(), []);
	usePageRefresh({
		bridge,
		active: props.active,
		subscribeResume: props.subscribeResume,
		mutationCompleted: props.mutationCompleted,
	});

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
	const latestLocale = useBridgeLocale(bridge, props);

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
	const { expanded, inlineSpace } = useInlineExpansion({
		frame,
		bridge,
		contentHeight,
		viewport: props.viewport,
		open: inline && frameStatus === "ready" && overlayCount > 0,
	});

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

	const connect = (port: MessagePort) => {
		const session = openHostBridge({
			port,
			latest,
			bridge,
			documentKey,
			updatePending,
			onFailure: failHandshake,
			locale: latestLocale.current,
			onOverlayCount: setOverlayCount,
			onContentHeight: setContentHeight,
			onPageShortcuts: setPageShortcuts,
			onReady: () => setFrameStatus("ready"),
			onStale: () => setUpdateAvailable(true),
			onSettleBack: () => {
				window.clearTimeout(backSettle.current);
				backSettle.current = window.setTimeout(
					() => bridge.current?.sendLocation(latest.current.navigation),
					PLUGIN_BACK_SETTLE_MS,
				);
			},
		});
		if (session !== undefined) {
			bridge.current = session;
			latest.current.onFlushReady(session.requestFlush);
		}
	};

	const { slow, srcDoc } = useFrameDocument({
		frame,
		connect,
		onFailure: failHandshake,
		serverUrl: props.serverUrl,
		load: props.onLoadDocument,
		compositionHash: props.compositionHash,
	});

	const chrome = { compact, leading: props.chromeLeading, safeAreaTop: props.viewport.safeAreaTop };
	if (frameStatus === "handshake-failure" && props.embedded) {
		return <EmbeddedFrameFailure inline={inline} onRetry={retryDocument} />;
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
			{persistenceFailed && <SaveFailure onRetry={retryDocument} />}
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
			{updateAvailable && props.embedded ? (
				<EmbeddedFrameUpdate inline={inline} onReload={props.onReloadCurrent} />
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
