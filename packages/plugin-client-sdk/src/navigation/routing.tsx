import { comparePluginRoutePaths } from "@ryot-io/contract/modules/plugins/manifest/route-paths";
import { pluginPath, savedViewPath } from "@ryot-io/contract/modules/plugins/navigation";
import { SavedViewReference } from "@ryot-io/contract/modules/plugins/references";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import type { DisplayText } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	type ClientPageContext,
	kernelPagePaths,
	type PluginBridgeInlineBox,
	type PluginEntityLocation,
	type PluginLeadingIntent,
	type PluginLogicalLocation,
} from "@ryot-io/plugin-client-contract";
import {
	type HotkeyChord,
	MotionScrollRoot,
	restoreScrollTop,
	useShortcut,
	ViewportProvider,
} from "@ryot-io/plugin-ui-sdk";
import { Effect, Fiber, Match, Result, Schema } from "effect";
import {
	type AnchorHTMLAttributes,
	type ComponentType,
	createContext,
	createElement,
	type CSSProperties,
	Fragment,
	type MouseEvent,
	type PointerEvent,
	type RefObject,
	useContext,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";

import { ActiveScreenContext } from "../active-screen";
import type { RyotNavigationTarget } from "../client/navigation-target";
import { usePluginNavigation, useRyot } from "../queries/provider";
import { applyProgress, prefersReducedMotion, settleProgress } from "./animator";
import { dragProgress, EDGE_SWIPE_WIDTH, shouldCommit, shouldEngage } from "./gesture";
import {
	type PluginScreen,
	type Presentation,
	presentScreens,
	type ResolvePluginScreen,
	type ScreenRole,
	screenView,
} from "./stack";
import type { PluginNavigationEntry } from "./store";

export type PluginHomeDefinition = { readonly component: ComponentType };

export type EntityRendererProps = Pick<PluginEntityLocation, "entityId" | "entitySchemaSlug">;

export type PluginEntityDefinition = { readonly component: ComponentType<EntityRendererProps> };

export type PluginRouteDefinition = { readonly path: string; readonly component: ComponentType };

export type PluginRouterDefinition = {
	readonly notFound?: ComponentType;
	readonly home?: PluginHomeDefinition;
	readonly routes?: readonly PluginRouteDefinition[];
	readonly entities?: Readonly<Record<string, PluginEntityDefinition>>;
};

type RouterContextValue = { params: Record<string, string>; location: PluginLogicalLocation };

const RouterContext = createContext<undefined | RouterContextValue>(undefined);

type PluginScreenSurface = {
	readonly isActive: boolean;
	readonly floatingRoot: null | HTMLElement;
	readonly scrollRootRef: RefObject<null | HTMLDivElement>;
};

type PluginChromeValue = {
	readonly back: () => void;
	readonly compact: boolean;
	readonly safeAreaTop: number;
	readonly openDrawer: () => void;
	readonly safeAreaBottom: number;
	readonly leading: PluginLeadingIntent;
	readonly entry: undefined | PluginNavigationEntry;
	readonly publishTitle: (title: null | DisplayText) => void;
};

const PluginChromeContext = createContext<undefined | PluginChromeValue>(undefined);

const PluginScreenContext = createContext<undefined | PluginScreenSurface>(undefined);

export const usePluginChrome = () => {
	const context = useContext(PluginChromeContext);
	if (!context) {
		throw new Error("Plugin chrome hooks must be used within a mounted plugin router");
	}
	return context;
};

export const usePluginScreenSurface = () => {
	const context = useContext(PluginScreenContext);
	if (!context) {
		throw new Error("Plugin screen hooks must be used within a mounted plugin screen");
	}
	return context;
};

export const useRyotViewport = () => {
	const { compact, safeAreaTop, safeAreaBottom } = usePluginChrome();

	return useMemo(
		() => ({ compact, safeAreaTop, safeAreaBottom }),
		[compact, safeAreaTop, safeAreaBottom],
	);
};

/** Publishes the active screen's title: a message the host renders, or user-authored text. */
export function usePluginTitle(title: null | DisplayText) {
	const { entry, publishTitle } = usePluginChrome();
	const { isActive } = usePluginScreenSurface();
	const [published, setPublished] = useState(title);
	if (JSON.stringify(published) !== JSON.stringify(title)) {
		setPublished(title);
	}

	useEffect(() => {
		if (isActive && entry !== undefined) {
			publishTitle(published);
		}
	}, [entry, isActive, publishTitle, published]);
}

export function usePageShortcut(
	shortcut: HotkeyChord,
	press: () => void,
	options: { readonly enabled?: boolean } = {},
) {
	const navigation = usePluginNavigation();
	const { isActive } = usePluginScreenSurface();
	const enabled = (options.enabled ?? true) && isActive;
	const handler = useEffectEvent(press);

	useShortcut(shortcut, () => press(), { enabled });
	useEffect(
		() => (enabled ? navigation.registerShortcut(shortcut, handler) : undefined),
		[enabled, navigation, shortcut],
	);
}

const useRouterContext = () => {
	const context = useContext(RouterContext);
	if (!context) {
		throw new Error("Plugin routing hooks must be used within a mounted plugin router");
	}
	return context;
};

export const usePluginLocation = () => useRouterContext().location;

export const usePluginParams = () => useRouterContext().params;

export const usePluginSearch = () =>
	Match.value(useRouterContext().location).pipe(
		Match.when({ kind: "route" }, ({ search }) => new URLSearchParams(search)),
		Match.when({ kind: "entity" }, ({ search }) => new URLSearchParams(search)),
		Match.exhaustive,
	);

type PluginLinkProps = { readonly to: RyotNavigationTarget } & Omit<
	AnchorHTMLAttributes<HTMLAnchorElement>,
	"href" | "target" | "download"
>;

const navigationTargetHref = (target: RyotNavigationTarget) =>
	Match.value(target).pipe(
		Match.when({ kind: "plugin-preferences" }, () => undefined),
		Match.when({ kind: "plugin-route" }, ({ path, search, packageId }) => {
			const searchString = search === undefined ? "" : new URLSearchParams(search).toString();
			const route = pluginPath(PluginPackageId.make(packageId), path);
			return searchString ? `${route}?${searchString}` : route;
		}),
		Match.when({ kind: "entity" }, ({ entityId }) => `/e/${encodeURIComponent(entityId)}`),
		Match.when({ kind: "saved-view" }, ({ reference }) => {
			const decoded = Result.getOrUndefined(Schema.decodeResult(SavedViewReference)(reference));
			return decoded === undefined || decoded.kind === "plugin"
				? undefined
				: savedViewPath(decoded);
		}),
		Match.when({ kind: "kernel-page" }, ({ page }) => kernelPagePaths[page]),
		Match.exhaustive,
	);

export const NavigationEnabledContext = createContext(true);

export const PluginLink = ({
	to,
	onClick,
	children,
	onKeyDown,
	onAuxClick,
	...rest
}: PluginLinkProps) => {
	const client = useRyot();
	const navigationEnabled = useContext(NavigationEnabledContext);
	const href = navigationTargetHref(to);

	const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
		onClick?.(event);
		if (event.defaultPrevented) {
			return;
		}
		event.preventDefault();
		if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
			return;
		}
		client.navigation.push(to);
	};
	const handleAuxClick = (event: MouseEvent<HTMLAnchorElement>) => {
		onAuxClick?.(event);
		if (!event.defaultPrevented) {
			event.preventDefault();
		}
	};

	if (!navigationEnabled) {
		return (
			<span title={rest.title} className={rest.className}>
				{children}
			</span>
		);
	}

	return (
		<a
			tabIndex={href === undefined ? 0 : undefined}
			role={href === undefined ? "link" : undefined}
			{...rest}
			href={href}
			onClick={handleClick}
			onAuxClick={handleAuxClick}
			onKeyDown={(event) => {
				onKeyDown?.(event);
				if (href === undefined && event.key === "Enter" && !event.defaultPrevented) {
					event.preventDefault();
					event.currentTarget.click();
				}
			}}
		>
			{children}
		</a>
	);
};

const DefaultNotFound = () => {
	const t = useT();
	return (
		<main>
			<h1>{t(kernelMessage("sdk.routing.not-found"))}</h1>
		</main>
	);
};

const EntityRendererUnavailable: ComponentType<EntityRendererProps> = () => {
	const t = useT();
	return (
		<main>
			<h1>{t(kernelMessage("sdk.routing.entity-renderer-unavailable"))}</h1>
		</main>
	);
};

const decodeSegment = (segment: string) => {
	try {
		return decodeURIComponent(segment);
	} catch {
		return segment;
	}
};

const matchRoute = (routes: readonly PluginRouteDefinition[], path: string) => {
	const segments = path.split("/");
	for (const route of [...routes].sort((left, right) =>
		comparePluginRoutePaths(left.path, right.path),
	)) {
		const patternSegments = route.path.split("/");
		if (patternSegments.length !== segments.length) {
			continue;
		}

		const params: Record<string, string> = {};
		const matched = patternSegments.every((patternSegment, index) => {
			const segment = segments[index] ?? "";
			if (patternSegment.startsWith("$")) {
				params[patternSegment.slice(1)] = decodeSegment(segment);
				return true;
			}
			return patternSegment === segment;
		});

		if (matched) {
			return { route, params };
		}
	}

	return undefined;
};

export const createPluginRouteResolver = (
	definition: PluginRouterDefinition,
): ResolvePluginScreen => {
	return (location) =>
		Match.value(location).pipe(
			Match.when({ kind: "route" }, (route) => {
				if (route.path === "/" && definition.home !== undefined) {
					return { params: {}, element: createElement(definition.home.component) };
				}
				const matched = matchRoute(definition.routes ?? [], route.path);
				if (matched === undefined) {
					return { params: {}, element: createElement(definition.notFound ?? DefaultNotFound) };
				}
				return { params: matched.params, element: createElement(matched.route.component) };
			}),
			Match.when({ kind: "entity" }, ({ entityId, entitySchemaSlug }) => {
				const Renderer =
					definition.entities?.[entitySchemaSlug]?.component ?? EntityRendererUnavailable;
				return { params: {}, element: createElement(Renderer, { entityId, entitySchemaSlug }) };
			}),
			Match.exhaustive,
		);
};

export const createClientPageRouteResolver =
	(
		component: ComponentType<Partial<EntityRendererProps>>,
		page: ClientPageContext,
	): ResolvePluginScreen =>
	(location) =>
		Match.value(location).pipe(
			Match.when({ kind: "route" }, () => ({
				params: page.route.params,
				element:
					page.target.kind === "entity"
						? createElement(EntityRendererUnavailable)
						: createElement(component),
			})),
			Match.when({ kind: "entity" }, ({ entityId, entitySchemaSlug }) => ({
				params: page.route.params,
				element:
					page.target.kind === "entity"
						? createElement(component, { entityId, entitySchemaSlug })
						: createElement(EntityRendererUnavailable),
			})),
			Match.exhaustive,
		);

const SCREEN_BOTTOM_PADDING = 32;

/**
 * Reports the scroll root's content height, its children and bottom padding, as they change. The
 * scroll height cannot shrink below the frame, so an auto-height host could never shrink it.
 */
const observeContentHeight = (root: HTMLElement, publish: (height: number) => void) => {
	const measure = () => {
		const top = root.getBoundingClientRect().top - root.scrollTop;
		const bottom = Math.max(
			0,
			...Array.from(root.children, (child) => child.getBoundingClientRect().bottom - top),
		);
		publish(Math.ceil(bottom + Number.parseFloat(getComputedStyle(root).paddingBottom || "0")));
	};
	const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
	const observeChildren = () => {
		resize?.disconnect();
		for (const child of root.children) {
			resize?.observe(child);
		}
		measure();
	};
	const children = new MutationObserver(observeChildren);
	children.observe(root, { childList: true });
	observeChildren();
	return () => {
		resize?.disconnect();
		children.disconnect();
	};
};

const screenBase: CSSProperties = {
	inset: 0,
	overflow: "hidden",
	position: "absolute",
	willChange: "transform",
	background: "var(--bg)",
};

const hiddenScreenStyle: CSSProperties = { ...screenBase, visibility: "hidden" };
const visibleScreenStyle: CSSProperties = { ...screenBase, visibility: "visible" };

const scrollerBase = { height: "100%", overflowY: "auto" } satisfies CSSProperties;

const scrimStyle: CSSProperties = {
	inset: 0,
	opacity: 0,
	background: "#000",
	position: "absolute",
	pointerEvents: "none",
};

const edgeStyle: CSSProperties = {
	left: 0,
	insetBlock: 0,
	position: "absolute",
	touchAction: "pan-y",
	width: EDGE_SWIPE_WIDTH,
};

const rootStyle: CSSProperties = { height: "100%", overflow: "hidden", position: "relative" };

const subscribeWindowSize = (listener: () => void) => {
	window.addEventListener("resize", listener);
	return () => window.removeEventListener("resize", listener);
};

/** A frame's own size is in whole pixels, so it can differ this much from the size it was given. */
const FRAME_SIZE_ROUNDING = 2;

const sizeChanged = (reported: number, given: number) =>
	Math.abs(reported - given) >= FRAME_SIZE_ROUNDING;

/**
 * The box the host reports, once this frame has grown past it. The report and the resize arrive
 * separately, and applying the box before the frame grows would move the content.
 */
const useExpandedBox = (box: undefined | PluginBridgeInlineBox) => {
	const expanded = useSyncExternalStore(
		subscribeWindowSize,
		() =>
			box !== undefined &&
			(sizeChanged(window.innerWidth, box.width) || sizeChanged(window.innerHeight, box.height)),
	);
	return expanded ? box : undefined;
};

const frameFor = (
	scrim: null | HTMLDivElement,
	screens: ReadonlyMap<string, HTMLDivElement>,
	outgoingKey: string | undefined,
	incomingKey: string | undefined,
) => ({
	scrim,
	incoming: incomingKey === undefined ? null : (screens.get(incomingKey) ?? null),
	outgoing: outgoingKey === undefined ? null : (screens.get(outgoingKey) ?? null),
});

const idle: Presentation = { kind: "idle" };

export const PluginRouter = () => {
	const navigation = usePluginNavigation();
	const rootRef = useRef<HTMLDivElement>(null);
	const scrimRef = useRef<HTMLDivElement>(null);
	const settling = useRef<undefined | Effect.Effect<void>>(undefined);
	const screenRefs = useRef(new Map<string, HTMLDivElement>());
	const focusTargets = useRef(new Map<string, HTMLElement>());
	const drag = useRef({
		dx: 0,
		dy: 0,
		vx: 0,
		width: 0,
		lastX: 0,
		lastAt: 0,
		active: false,
		engaged: false,
	});
	const [gesturePresentation, setGesturePresentation] = useState<Presentation>(idle);
	const snapshot = useSyncExternalStore(navigation.subscribe, navigation.getSnapshot);
	const { entry, compact, leading, screens, edgeBack, transition, safeAreaTop, safeAreaBottom } =
		snapshot;
	const box = useExpandedBox(snapshot.inlineBox);
	const chrome = useMemo<PluginChromeValue>(
		() => ({
			entry,
			compact,
			leading,
			safeAreaTop,
			safeAreaBottom,
			back: navigation.back,
			openDrawer: navigation.openDrawer,
			publishTitle: navigation.publishTitle,
		}),
		[compact, entry, leading, navigation, safeAreaBottom, safeAreaTop],
	);
	const popping = useMemo(
		() =>
			transition !== undefined && compact && !prefersReducedMotion()
				? { kind: "popping" as const, leaving: transition.leaving, incoming: transition.incoming }
				: undefined,
		[compact, transition],
	);
	if (transition !== undefined && popping === undefined && gesturePresentation !== idle) {
		setGesturePresentation(idle);
	}
	const presentation = popping ?? gesturePresentation;
	const presented = useMemo(() => presentScreens(screens, presentation), [screens, presentation]);
	const activeScreen = screens.at(-1);
	const activeView = activeScreen === undefined ? undefined : screenView(activeScreen);
	const activeKey = activeView?.key;
	const activeIdentity = activeView?.identity;

	useLayoutEffect(() => {
		if (transition === undefined) {
			return undefined;
		}
		if (popping === undefined) {
			settling.current = undefined;
			navigation.completeTransition(transition.id);
			return undefined;
		}
		const frame = frameFor(
			scrimRef.current,
			screenRefs.current,
			popping.leaving.key,
			popping.incoming,
		);
		const from =
			gesturePresentation.kind === "dragging"
				? dragProgress(drag.current.dx, drag.current.width)
				: 0;
		const settle = settling.current ?? settleProgress(frame, from, 1);
		settling.current = undefined;
		const fiber = Effect.runFork(
			Effect.andThen(
				settle,
				Effect.sync(() => {
					setGesturePresentation(idle);
					navigation.completeTransition(transition.id);
				}),
			),
		);
		return () => {
			Effect.runFork(Fiber.interrupt(fiber));
		};
	}, [gesturePresentation, navigation, popping, transition]);

	useLayoutEffect(() => {
		if (presentation.kind !== "idle") {
			return;
		}
		for (const element of screenRefs.current.values()) {
			element.style.transform = "";
		}
		if (scrimRef.current) {
			scrimRef.current.style.opacity = "0";
		}
	}, [presentation]);

	useEffect(() => {
		if (presentation.kind !== "idle" || activeKey === undefined || activeIdentity === undefined) {
			return;
		}
		const change = navigation.views.enter({ key: activeKey, identity: activeIdentity });
		if ((change !== "new" && change !== "restore") || !document.hasFocus()) {
			return;
		}
		const shell = screenRefs.current.get(activeKey);
		const previous = change === "restore" ? focusTargets.current.get(activeIdentity) : undefined;
		(previous?.isConnected && shell?.contains(previous) ? previous : shell)?.focus({
			preventScroll: true,
		});
	}, [activeIdentity, activeKey, navigation, presentation]);

	const beginDrag = (event: PointerEvent<HTMLDivElement>) => {
		if (drag.current.active || settling.current !== undefined || screens.length < 2) {
			return;
		}
		drag.current = {
			dx: 0,
			dy: 0,
			vx: 0,
			active: true,
			engaged: false,
			lastX: event.clientX,
			lastAt: event.timeStamp,
			width: rootRef.current?.clientWidth ?? 0,
		};
	};

	const moveDrag = (event: PointerEvent<HTMLDivElement>, originX: number, originY: number) => {
		const current = drag.current;
		if (!current.active) {
			return;
		}
		const elapsed = event.timeStamp - current.lastAt;
		current.vx = elapsed > 0 ? (event.clientX - current.lastX) / elapsed : 0;
		current.lastX = event.clientX;
		current.lastAt = event.timeStamp;
		current.dx = event.clientX - originX;
		current.dy = event.clientY - originY;
		if (!current.engaged && shouldEngage(current)) {
			current.engaged = true;
			setGesturePresentation({ kind: "dragging" });
		}
		if (!current.engaged || prefersReducedMotion()) {
			return;
		}
		applyProgress(
			frameFor(scrimRef.current, screenRefs.current, screens.at(-1)?.key, screens.at(-2)?.key),
			dragProgress(current.dx, current.width),
		);
	};

	const endDrag = () => {
		const current = drag.current;
		if (!current.active) {
			return;
		}
		current.active = false;
		const frame = frameFor(
			scrimRef.current,
			screenRefs.current,
			screens.at(-1)?.key,
			screens.at(-2)?.key,
		);
		const progress = dragProgress(current.dx, current.width);
		if (!current.engaged || !shouldCommit(current)) {
			Effect.runFork(
				Effect.andThen(
					settleProgress(frame, progress, 0),
					Effect.sync(() => {
						if (!drag.current.active) {
							setGesturePresentation(idle);
						}
					}),
				),
			);
			return;
		}
		settling.current = settleProgress(frame, progress, 1);
		navigation.back();
	};

	if (presented.length === 0) {
		return null;
	}

	const scrimAfter = presentation.kind === "popping" ? "active" : "beneath";

	return (
		<PluginChromeContext.Provider value={chrome}>
			<ViewportProvider compact={chrome.compact} safeAreaBottom={safeAreaBottom}>
				<div
					ref={rootRef}
					style={
						box === undefined
							? rootStyle
							: {
									...rootStyle,
									clipPath: `inset(${box.visibleTop}px 0 calc(100% - ${box.visibleBottom}px) 0)`,
								}
					}
				>
					{presented.map(({ role, screen }) => (
						<Fragment key={screenView(screen).identity}>
							<Screen
								box={box}
								role={role}
								screen={screen}
								refs={screenRefs}
								focusTargets={focusTargets}
								safeAreaBottom={safeAreaBottom}
							/>
							{role === scrimAfter && <div ref={scrimRef} aria-hidden="true" style={scrimStyle} />}
						</Fragment>
					))}
					{edgeBack && <EdgeStrip onEnd={endDrag} onMove={moveDrag} onStart={beginDrag} />}
				</div>
			</ViewportProvider>
		</PluginChromeContext.Provider>
	);
};

function EdgeStrip(props: {
	readonly onEnd: () => void;
	readonly onStart: (event: PointerEvent<HTMLDivElement>) => void;
	readonly onMove: (event: PointerEvent<HTMLDivElement>, originX: number, originY: number) => void;
}) {
	const origin = useRef({ x: 0, y: 0 });

	return (
		<div
			style={edgeStyle}
			aria-hidden="true"
			data-plugin-edge="back"
			onPointerUp={props.onEnd}
			onPointerCancel={props.onEnd}
			onPointerMove={(event) => props.onMove(event, origin.current.x, origin.current.y)}
			onPointerDown={(event) => {
				origin.current = { x: event.clientX, y: event.clientY };
				if (typeof event.currentTarget.setPointerCapture === "function") {
					event.currentTarget.setPointerCapture(event.pointerId);
				}
				props.onStart(event);
			}}
		/>
	);
}

function Screen(props: {
	readonly role: ScreenRole;
	readonly screen: PluginScreen;
	readonly safeAreaBottom: number;
	readonly box: undefined | PluginBridgeInlineBox;
	readonly refs: RefObject<Map<string, HTMLDivElement>>;
	readonly focusTargets: RefObject<Map<string, HTMLElement>>;
}) {
	const navigation = usePluginNavigation();
	const active = props.role === "active";
	const scrollRoot = useRef<HTMLDivElement>(null);
	const [floatingRoot, setFloatingRoot] = useState<null | HTMLDivElement>(null);
	const { box } = props;
	const { params, location } = props.screen;
	const { key, identity } = screenView(props.screen);
	const value = useMemo(() => ({ params, location }), [location, params]);
	const surface = useMemo<PluginScreenSurface>(
		() => ({ floatingRoot, isActive: active, scrollRootRef: scrollRoot }),
		[active, floatingRoot],
	);
	const { focusTargets } = props;
	useLayoutEffect(
		() => () => {
			focusTargets.current.delete(identity);
		},
		[focusTargets, identity],
	);
	useLayoutEffect(() => {
		const top = navigation.views.saved({ key, identity });
		return scrollRoot.current === null || top === undefined
			? undefined
			: restoreScrollTop(scrollRoot.current, top);
	}, [identity, key, navigation]);
	useLayoutEffect(() => {
		if (!active) {
			return undefined;
		}
		return navigation.subscribe(() => {
			if (scrollRoot.current !== null) {
				navigation.views.save({ key, identity }, scrollRoot.current.scrollTop);
			}
		});
	}, [active, identity, key, navigation]);
	useLayoutEffect(() => {
		const root = scrollRoot.current;
		if (!active || root === null) {
			return undefined;
		}
		return observeContentHeight(root, navigation.publishContentHeight);
	}, [active, navigation]);
	return (
		<div
			tabIndex={-1}
			inert={!active}
			aria-hidden={active ? undefined : true}
			onFocus={(event) => focusTargets.current.set(identity, event.target)}
			style={{
				...(props.role === "hidden" ? hiddenScreenStyle : visibleScreenStyle),
				...(box === undefined ? {} : { background: "transparent" }),
			}}
			ref={(element) => {
				if (element === null) {
					return undefined;
				}
				props.refs.current.set(key, element);
				return () => {
					props.refs.current.delete(key);
				};
			}}
		>
			<PluginScreenContext.Provider value={surface}>
				<ActiveScreenContext.Provider value={active}>
					<RouterContext.Provider value={value}>
						<MotionScrollRoot
							ref={scrollRoot}
							style={
								box === undefined
									? {
											...scrollerBase,
											paddingBottom: Math.max(SCREEN_BOTTOM_PADDING, props.safeAreaBottom),
										}
									: {
											top: box.top,
											left: box.left,
											width: box.width,
											height: box.height,
											position: "absolute",
											paddingBottom: SCREEN_BOTTOM_PADDING,
										}
							}
						>
							{props.screen.element}
						</MotionScrollRoot>
						<div ref={setFloatingRoot} />
					</RouterContext.Provider>
				</ActiveScreenContext.Provider>
			</PluginScreenContext.Provider>
		</div>
	);
}
