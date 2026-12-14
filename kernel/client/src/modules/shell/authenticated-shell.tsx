import { formatDisplayText } from "@ryot-io/i18n/format";
import type { DisplayText } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { KERNEL_SHORTCUTS, type KernelShortcut } from "@ryot-io/plugin-client-contract";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	DestructiveConfirmation,
	useShortcut,
	useValueChange,
} from "@ryot-io/plugin-ui-sdk";
import {
	useNavigate,
	useParams,
	useRouteContext,
	useRouter,
	useRouterState,
} from "@tanstack/react-router";
import { Effect } from "effect";
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { arrangementQuery } from "#/modules/applications/service";
import { assistantAttentionEntries, useAssistantActivity } from "#/modules/assistant/activity";
import {
	AssistantPanel,
	AssistantPanelContext,
	useAssistantPanel,
} from "#/modules/assistant/panel";
import { useAuthenticatedSession } from "#/modules/auth/session-boundary";
import { BackgroundSubmissionTrayView } from "#/modules/background-submissions/tray";
import { CommandCenter } from "#/modules/command-center/command-center";
import { useIsDemoSession } from "#/modules/demo-protection";
import { DeviceScope, ReturnShortcutBar } from "#/modules/device/lifecycle";
import { IosLiveActivityScope } from "#/modules/ios-live-activities/lifecycle";
import { EdgeGesture } from "#/modules/navigation/edge-gesture";
import {
	hasNavigationChrome,
	isApplicationHomePath,
	isNavigationEditorPath,
	isSettingsPath,
	resolveEdge,
} from "#/modules/navigation/edge-intent";
import { historyEntry } from "#/modules/navigation/history-entry";
import { toNavigationRequest } from "#/modules/plugins/catalog/location";
import { usePluginCatalog } from "#/modules/plugins/catalog/provider";
import {
	AppSwitcher,
	hasOtherApps,
	ManageAppsLink,
	MissingAppNotice,
	useActiveApp,
} from "#/modules/shell/app-switcher";
import {
	ClientPagePresentationContext,
	createClientPagePresentationController,
	EdgeContext,
	emptyClientPagePresentation,
	matchesEntry,
	NavigationEditorContext,
	type NavigationEditorController,
	PluginTitleContext,
	type ShellChrome,
	ShellChromeContext,
} from "#/modules/shell/authenticated-shell-context";
import { useDesktopEffect, useIsDesktop } from "#/modules/shell/breakpoint";
import { DesktopSidebar } from "#/modules/shell/desktop-sidebar";
import {
	activeDestinationKey,
	CALENDAR_HREF,
	HISTORY_HREF,
	HOME_HREF,
	isDestinationRoot,
	navigationItems,
	phoneDestinations,
	type ShellNavigation,
	shellNavigation,
} from "#/modules/shell/destinations";
import { MobileDrawer } from "#/modules/shell/mobile-drawer";
import { NavigationEditorSidebarPanel } from "#/modules/shell/navigation-editor/editor-frames";
import {
	type NavigationEditorSection,
	navigationEditorSection,
} from "#/modules/shell/navigation-editor/editor-panel";
import { useNavigationEditor } from "#/modules/shell/navigation-editor/use-navigation-editor";
import { PhoneBar } from "#/modules/shell/phone-bar";
import { useSafeAreaInsets } from "#/modules/shell/safe-area";
import type { SidebarDestinations, SidebarNavProps } from "#/modules/shell/sidebar-nav";
import { AddTrackerDialog } from "#/modules/trackers/add-tracker";
import { useStableHandler } from "#/modules/ui/use-stable-handler";

export function AuthenticatedShell(props: {
	readonly isPro: boolean;
	readonly children: ReactNode;
}) {
	const t = useT();
	const drawerId = useId();
	const router = useRouter();
	const navigate = useNavigate();
	const activity = useAssistantActivity();
	const { conversationId: routeConversationId } = useParams({ strict: false });
	const [dismissedAttention, setDismissedAttention] = useState<ReadonlySet<string>>(new Set());
	const isDesktop = useIsDesktop();
	const safeAreaInsets = useSafeAreaInsets();
	const { catalog } = usePluginCatalog();
	const arrangement = useRyotQuery(arrangementQuery);
	const { state, search, pathname, searchStr } = useRouterState({
		select: (routerState) => routerState.resolvedLocation ?? routerState.location,
	});
	const assistantPanel = useAssistantPanel({ pathname, compact: !isDesktop });
	const triggerRef = useRef<HTMLElement>(null);
	const { scope, theme, server, runtime, backInterceptors } = useRouteContext({
		from: "/_authenticated",
	});
	const activeApp = useActiveApp(theme);
	const navigateDeviceTarget = (target: Parameters<typeof toNavigationRequest>[0]["target"]) => {
		const request = toNavigationRequest({ target, mode: "push", type: "navigate" }, catalog);
		if (request) {
			void navigate({ href: request.href });
		}
	};
	const [drawerOpen, setDrawerOpen] = useState(false);
	const [searchOpen, setSearchOpen] = useState(false);
	const [addingTracker, setAddingTracker] = useState(false);
	const [presentationState, setPresentationState] = useState(emptyClientPagePresentation);
	const [discarding, setDiscarding] = useState(false);
	const settingsActive = isSettingsPath(pathname);
	const editorActive = isNavigationEditorPath(pathname);
	const editorSection = navigationEditorSection(search);
	const navigationChrome = hasNavigationChrome(pathname);
	const shellNav = useMemo(
		() => (arrangement.data === undefined ? emptyNavigation : shellNavigation(arrangement.data)),
		[arrangement.data],
	);
	const destinations = useMemo(() => navigationItems(shellNav), [shellNav]);
	const sidebarDestinations = destinationsState(arrangement, shellNav);
	const activeKey = activeDestinationKey(destinations, pathname);
	const homeActive = isApplicationHomePath(pathname);
	const activeFixed = fixedDestination(pathname, activeKey);
	const entry = historyEntry(state);
	const [presentation] = useState(() =>
		createClientPagePresentationController(setPresentationState),
	);
	const {
		header: pluginHeader,
		readiness: pluginScreenState,
		overlayCount: pluginOverlayCount,
	} = presentationState;
	useValueChange(entry.key, () => setAddingTracker(false));
	useValueChange(navigationChrome, (chrome) => {
		if (!chrome) {
			setDrawerOpen(false);
		}
	});
	const pluginTitle =
		pluginHeader !== null && matchesEntry(pluginHeader, entry) && pluginHeader.title !== null
			? formatDisplayText(t, pluginHeader.title)
			: null;
	const { session, stopError, stopPending, authSnapshot, impersonation, stopImpersonation } =
		useAuthenticatedSession(runtime, server);
	const isDemo = useIsDemoSession(session);
	const navigateTo = (href: string) => void navigate({ href });
	const toggleAssistant = useStableHandler(assistantPanel.toggle);
	const sidebarAssistant = {
		mood: activity.mood,
		onOpen: assistantPanel.toggle,
		attention: activity.attention.length,
	};
	const onKernelShortcut = useCallback(
		(shortcut: KernelShortcut) => {
			if (shortcut === "command-center") {
				setSearchOpen(true);
			} else {
				toggleAssistant();
			}
		},
		[toggleAssistant],
	);
	const editor = useNavigationEditor({
		active: editorActive,
		refetch: arrangement.refetch,
		arrangement: arrangement.data,
	});
	const openEditor = (section: NavigationEditorSection) => {
		void navigate({ to: "/navigation", search: { section } });
	};
	const leaveEditor = () => {
		setDiscarding(false);
		if (router.history.canGoBack()) {
			router.history.back();
			return;
		}
		void navigate({ replace: true, href: HOME_HREF });
	};
	const requestLeaveEditor = useStableHandler(() => {
		if (editor.isDirty) {
			setDiscarding(true);
			return true;
		}
		leaveEditor();
		return true;
	});
	const saveEditor = useStableHandler(() => {
		void Effect.runPromise(
			Effect.tap(editor.save(), (saved) =>
				Effect.sync(() => {
					if (saved) {
						leaveEditor();
					}
				}),
			),
		);
	});
	const goBack = useStableHandler(() => {
		if (backInterceptors.run()) {
			return;
		}
		if (editorActive) {
			requestLeaveEditor();
			return;
		}
		router.history.back();
	});
	const editorController = useMemo<NavigationEditorController>(
		() => ({ editor, readOnly: isDemo, onSave: saveEditor, onLeave: requestLeaveEditor }),
		[editor, isDemo, requestLeaveEditor, saveEditor],
	);
	const hasPluginBackScreen =
		pluginScreenState !== null &&
		matchesEntry(pluginScreenState, entry) &&
		pluginScreenState.hasPreviousScreen;

	const edge = resolveEdge({
		pathname,
		isDesktop,
		hasPluginBackScreen,
		canGoBack: router.history.canGoBack(),
		hasIframeOverlay: pluginOverlayCount > 0,
		atRoot: isDestinationRoot(destinations, pathname),
	});
	const phoneBar =
		!isDesktop && edge.intent === "drawer" && !hasPluginBackScreen && pluginOverlayCount === 0;
	const safeAreaBottom = phoneBar ? 0 : safeAreaInsets.safeAreaBottom;
	const shellChrome = useMemo<ShellChrome>(
		() => ({
			drawerId,
			triggerRef,
			onBack: goBack,
			...safeAreaInsets,
			safeAreaBottom,
			onKernelShortcut,
			isDrawerOpen: drawerOpen,
			onOpenDrawer: () => setDrawerOpen(true),
		}),
		[drawerId, drawerOpen, goBack, onKernelShortcut, safeAreaBottom, safeAreaInsets],
	);

	useEffect(() => {
		if (!editorActive || !editor.isDirty || discarding) {
			return undefined;
		}
		return backInterceptors.register(() => {
			setDiscarding(true);
			return true;
		});
	}, [backInterceptors, editorActive, editor.isDirty, discarding]);
	useDesktopEffect(() => setDrawerOpen(false));
	useShortcut(KERNEL_SHORTCUTS.commandCenter, () => setSearchOpen(true));
	useShortcut(KERNEL_SHORTCUTS.assistant, toggleAssistant);

	const navigation = {
		activeKey,
		activeFixed,
		onNavigate: navigateTo,
		assistant: sidebarAssistant,
		destinations: sidebarDestinations,
		onEdit: () => openEditor("shown"),
		onOpenSearch: () => setSearchOpen(true),
		onAddTracker: () => setAddingTracker(true),
		manageApps: hasOtherApps(activeApp) ? null : <ManageAppsLink />,
		appSwitcher: hasOtherApps(activeApp) ? (
			<AppSwitcher active={activeApp} onLaunch={(href) => window.location.assign(href)} />
		) : null,
	};

	return (
		<div data-testid="authenticated-shell" className="flex h-dvh min-h-0 flex-col md:flex-row">
			<DesktopSidebar
				{...navigation}
				session={session}
				isPro={props.isPro}
				shortcutsEnabled={isDesktop}
				activeSettings={settingsActive}
				onNavigateSettings={() => navigate({ href: "/settings" })}
				editorPanel={
					editorActive && isDesktop ? (
						<NavigationEditorSidebarPanel
							editor={editor}
							readOnly={isDemo}
							onSave={saveEditor}
							onLeave={requestLeaveEditor}
							initialSection={editorSection}
						/>
					) : null
				}
			/>
			<EdgeGesture edge={edge} onBack={goBack} isOpen={drawerOpen} />
			<MobileDrawer
				{...navigation}
				session={session}
				isPro={props.isPro}
				drawerId={drawerId}
				isOpen={drawerOpen}
				triggerRef={triggerRef}
				activeSettings={settingsActive}
				onOpen={() => setDrawerOpen(true)}
				onClose={() => setDrawerOpen(false)}
				onNavigateSettings={() => navigate({ href: "/settings" })}
				swipeToOpen={edge.intent === "drawer" && edge.owner === "kernel"}
			/>
			<DeviceScope scope={scope} runtime={runtime} onNavigate={navigateDeviceTarget} />
			<IosLiveActivityScope scope={scope} runtime={runtime} catalog={catalog} />
			<NavigationEditorContext value={editorController}>
				<ClientPagePresentationContext value={presentation}>
					<PluginTitleContext value={pluginTitle}>
						<EdgeContext value={edge}>
							<ShellChromeContext value={shellChrome}>
								<div
									inert={drawerOpen}
									data-testid="shell-content"
									data-drawer-open={drawerOpen || undefined}
									className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden transition-transform duration-150 data-drawer-open:translate-x-[18px] motion-reduce:transition-none"
								>
									{impersonation && authSnapshot.status === "authenticated" && (
										<ImpersonationBanner
											error={stopError}
											pending={stopPending}
											user={authSnapshot.user}
											onStop={stopImpersonation}
											expiresAt={impersonation.expiresAt}
										/>
									)}
									{activeApp.status === "missing" && <MissingAppNotice />}
									<div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
										<AssistantPanelContext value={assistantPanel.show}>
											{props.children}
										</AssistantPanelContext>
									</div>
									<ReturnShortcutBar
										scope={scope}
										runtime={runtime}
										safeAreaBottom={safeAreaBottom}
										onNavigate={navigateDeviceTarget}
										isCurrent={(target) =>
											toNavigationRequest({ target, mode: "push", type: "navigate" }, catalog)
												?.href === `${pathname}${searchStr}`
										}
									/>
									{phoneBar && (
										<PhoneBar
											pathname={pathname}
											activeKey={activeKey}
											homeActive={homeActive}
											onNavigate={navigateTo}
											historyActive={pathname === "/history"}
											onOpenSearch={() => setSearchOpen(true)}
											destinations={phoneDestinations(shellNav)}
											guided={
												!isDemo && arrangement.data?.guidedNavigation ? arrangement.data : undefined
											}
										/>
									)}
								</div>
								<AssistantPanel disabled={isDemo} compact={!isDesktop} panel={assistantPanel} />
							</ShellChromeContext>
						</EdgeContext>
					</PluginTitleContext>
				</ClientPagePresentationContext>
			</NavigationEditorContext>
			<BackgroundSubmissionTrayView
				catalog={catalog}
				compact={!isDesktop}
				onReload={() => window.location.reload()}
				safeAreaBottom={safeAreaInsets.safeAreaBottom}
				entries={assistantAttentionEntries({
					t,
					dismissed: dismissedAttention,
					onReview: assistantPanel.show,
					conversations: activity.attention,
					onDismiss: (id) => setDismissedAttention((dismissed) => new Set([...dismissed, id])),
					activeConversationId:
						assistantPanel.open && assistantPanel.view.kind === "conversation"
							? assistantPanel.view.conversationId
							: (routeConversationId ?? null),
				})}
			/>
			{discarding && (
				<DestructiveConfirmation
					onConfirm={leaveEditor}
					onClose={() => setDiscarding(false)}
					title={t(kernelMessage("client.shell.discard.title"))}
					detail={t(kernelMessage("client.shell.discard.detail"))}
					cancelLabel={t(kernelMessage("client.shell.discard.keep"))}
					actionLabel={t(kernelMessage("client.shell.discard.confirm"))}
				/>
			)}
			{addingTracker && (
				<AddTrackerDialog compact={!isDesktop} onClose={() => setAddingTracker(false)} />
			)}
			<CommandCenter
				scope={scope}
				open={searchOpen}
				catalog={catalog}
				runtime={runtime}
				onClose={() => setSearchOpen(false)}
				onNavigate={(href) => void navigate({ href })}
				onAsk={(text) => {
					setSearchOpen(false);
					assistantPanel.ask(text);
				}}
			/>
		</div>
	);
}

const emptyNavigation: ShellNavigation = { more: [], pages: [], primary: [] };

const destinationsState = (
	arrangement: { readonly data: unknown; readonly status: string; readonly refetch: () => void },
	navigation: ShellNavigation,
): SidebarDestinations => {
	if (arrangement.data !== undefined) {
		return { ...navigation, status: "ready" };
	}
	return arrangement.status === "error"
		? { status: "error", retry: arrangement.refetch }
		: { status: "loading" };
};

const fixedDestination = (
	pathname: string,
	activeKey: null | string,
): SidebarNavProps["activeFixed"] => {
	if (isApplicationHomePath(pathname)) {
		return "home";
	}
	return pathname === HISTORY_HREF || (pathname === CALENDAR_HREF && activeKey === null)
		? "history"
		: null;
};

function ImpersonationBanner(props: {
	readonly pending: boolean;
	readonly expiresAt: number;
	readonly onStop: () => void;
	readonly error: undefined | DisplayText;
	readonly user: { readonly name: string; readonly email: string };
}) {
	const t = useT();
	return (
		<aside
			role="status"
			data-testid="impersonation-banner"
			className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-warning-soft px-4 py-2 text-body text-warning"
		>
			<p>
				{t(
					kernelMessage("client.shell.impersonation.banner", {
						name: props.user.name,
						email: props.user.email,
						expiration: new Date(props.expiresAt),
					}),
				)}
			</p>
			{props.error && <p role="alert">{formatDisplayText(t, props.error)}</p>}
			<Button type="button" variant="secondary" onClick={props.onStop} disabled={props.pending}>
				{t(
					kernelMessage(
						props.pending
							? "client.shell.impersonation.stopping"
							: "client.shell.impersonation.stop",
					),
				)}
			</Button>
		</aside>
	);
}
