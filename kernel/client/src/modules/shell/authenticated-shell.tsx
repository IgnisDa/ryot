import { formatDisplayText } from "@ryot-io/i18n/format";
import type { DisplayText } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { KERNEL_SHORTCUTS, type KernelShortcut } from "@ryot-io/plugin-client-contract";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	DestructiveConfirmation,
	StatusMessage,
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

import { UsagePlaceContext } from "#/modules/analytics/place";
import { arrangementQuery } from "#/modules/applications/service";
import { assistantAttentionEntries, useAssistantActivity } from "#/modules/assistant/activity";
import { AssistantPanel, useAssistantPanel } from "#/modules/assistant/panel";
import { AssistantPanelContext } from "#/modules/assistant/panel-context";
import { useAuthenticatedSession } from "#/modules/auth/session-boundary";
import { SessionEndedBar } from "#/modules/auth/session-ended";
import { useSignOut } from "#/modules/auth/sign-out";
import { BackgroundSubmissionTrayView } from "#/modules/background-submissions/tray";
import { CommandCenter } from "#/modules/command-center/command-center";
import { useIsDemoSession } from "#/modules/demo-protection";
import { DeviceScope, ReturnShortcutBar } from "#/modules/device/lifecycle";
import { useHomeProfile } from "#/modules/home/profile";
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
import { useStepBack } from "#/modules/navigation/step-back";
import { toNavigationRequest } from "#/modules/plugins/catalog/location";
import { usePluginCatalog } from "#/modules/plugins/catalog/provider";
import { SetupChanges } from "#/modules/setup-changes/service";
import { useSetupChangeEntries } from "#/modules/setup-changes/use-setup-changes";
import {
	AppSwitcher,
	hasOtherApps,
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
	HOME_HREF,
	isDestinationRoot,
	type NavigationItem,
	navigationItems,
	phoneDestinations,
} from "#/modules/shell/destinations";
import { MobileDrawer } from "#/modules/shell/mobile-drawer";
import { NavigationEditorSidebarPanel } from "#/modules/shell/navigation-editor/editor-frames";
import {
	type NavigationEditorSection,
	navigationEditorSection,
} from "#/modules/shell/navigation-editor/editor-panel";
import { useNavigationEditor } from "#/modules/shell/navigation-editor/use-navigation-editor";
import { PHONE_BAR_HEIGHT, PhoneBar } from "#/modules/shell/phone-bar";
import { useSafeAreaInsets } from "#/modules/shell/safe-area";
import type { SidebarDestinations } from "#/modules/shell/sidebar-nav";
import { AddTrackerDialog } from "#/modules/trackers/add-tracker";
import { useStableHandler } from "#/modules/ui/use-stable-handler";

export function AuthenticatedShell(props: { readonly children: ReactNode }) {
	const t = useT();
	const drawerId = useId();
	const router = useRouter();
	const navigate = useNavigate();
	const stepBack = useStepBack();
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
	const { scope, theme, server, runtime, hostServices, backInterceptors } = useRouteContext({
		from: "/_authenticated",
	});
	const setupChanges = useSetupChangeEntries(runtime.runSync(SetupChanges));
	const activeApp = useActiveApp(theme);
	const homeProfile = useHomeProfile(false);
	const deviceTargetHref = (target: Parameters<typeof toNavigationRequest>[0]["target"]) =>
		toNavigationRequest({ target, mode: "push", type: "navigate" }, catalog)?.href;
	const isCurrentDeviceTarget = (target: Parameters<typeof deviceTargetHref>[0]) =>
		deviceTargetHref(target) === `${pathname}${searchStr}`;
	const navigateDeviceTarget = (target: Parameters<typeof deviceTargetHref>[0]) => {
		const href = deviceTargetHref(target);
		if (href !== undefined && !isCurrentDeviceTarget(target)) {
			void navigate({ href });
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
	const destinations = useMemo(
		() => (arrangement.data === undefined ? [] : navigationItems(arrangement.data)),
		[arrangement.data],
	);
	const sidebarDestinations = destinationsState(arrangement, destinations);
	const activeKey = activeDestinationKey(destinations, pathname);
	const homeActive = isApplicationHomePath(pathname);
	const onPersonalHome =
		homeActive &&
		!homeProfile.isPending &&
		homeProfile.isPersonal &&
		homeProfile.start !== "session" &&
		homeProfile.start !== "photos";
	const entry = historyEntry(state);
	const [presentation] = useState(() =>
		createClientPagePresentationController(setPresentationState),
	);
	const {
		header: pluginHeader,
		readiness: pluginScreenState,
		overlayCount: pluginOverlayCount,
	} = presentationState;
	useValueChange(entry.key, () => {
		setAddingTracker(false);
		setSearchOpen(false);
	});
	useValueChange(navigationChrome, (chrome) => {
		if (!chrome) {
			setDrawerOpen(false);
		}
	});
	const pluginTitle =
		pluginHeader !== null && matchesEntry(pluginHeader, entry) && pluginHeader.title !== null
			? formatDisplayText(t, pluginHeader.title)
			: null;
	const { signOut, error: signOutError } = useSignOut(runtime, server);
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
		stepBack(() => void navigate({ replace: true, href: HOME_HREF }));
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
		stepBack(() => void navigate({ replace: true, href: HOME_HREF }));
	});
	const editorController = useMemo<NavigationEditorController>(
		() => ({
			editor,
			readOnly: isDemo,
			onSave: saveEditor,
			onLeave: requestLeaveEditor,
			onAddTracker: () => setAddingTracker(true),
		}),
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
		homeActive,
		onNavigate: navigateTo,
		assistant: sidebarAssistant,
		destinations: sidebarDestinations,
		onEdit: () => openEditor("shown"),
		onOpenSearch: () => setSearchOpen(true),
		appSwitcher: hasOtherApps(activeApp) ? (
			<AppSwitcher active={activeApp} onLaunch={(href) => window.location.assign(href)} />
		) : null,
	};

	return (
		// The body is positioned for dialog backdrops, so absolute descendants without a nearer positioned
		// ancestor would escape their scrollers and make the document scroll.
		<div
			data-testid="authenticated-shell"
			className="relative flex h-[calc(100dvh-var(--keyboard-inset,0px))] min-h-0 flex-col overflow-clip md:flex-row"
		>
			<DesktopSidebar
				{...navigation}
				session={session}
				onSignOut={signOut}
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
							onAddTracker={() => setAddingTracker(true)}
						/>
					) : null
				}
			/>
			<EdgeGesture edge={edge} onBack={goBack} isOpen={drawerOpen} />
			<MobileDrawer
				{...navigation}
				session={session}
				onSignOut={signOut}
				drawerId={drawerId}
				isOpen={drawerOpen}
				triggerRef={triggerRef}
				activeSettings={settingsActive}
				onOpen={() => setDrawerOpen(true)}
				onClose={() => setDrawerOpen(false)}
				onNavigateSettings={() => navigate({ href: "/settings" })}
				swipeToOpen={edge.intent === "drawer" && edge.owner === "kernel"}
			/>
			<DeviceScope
				scope={scope}
				catalog={catalog}
				runtime={runtime}
				navigation={{ hrefOf: deviceTargetHref, open: navigateDeviceTarget }}
			/>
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
									className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden transition-transform duration-150 data-drawer-open:translate-x-4.5 motion-reduce:transition-none"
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
									{authSnapshot.status === "missing" && <SessionEndedBar />}
									{signOutError && (
										<div className="border-b border-border px-4 py-2">
											<StatusMessage
												tone="error"
												action={{
													onClick: signOut,
													label: t(kernelMessage("common.action.try-again")),
												}}
											>
												{formatDisplayText(t, signOutError)}
											</StatusMessage>
										</div>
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
										// A personal Home has its own sections for picking up where someone left off.
										isCurrent={(target) => onPersonalHome || isCurrentDeviceTarget(target)}
									/>
									{phoneBar && (
										<PhoneBar
											activeKey={activeKey}
											homeActive={homeActive}
											onNavigate={navigateTo}
											onOpenMore={() => setDrawerOpen(true)}
											onOpenSearch={() => setSearchOpen(true)}
											destinations={phoneDestinations(destinations)}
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
				edge={
					pluginOverlayCount > 0
						? { side: "top", inset: safeAreaInsets.safeAreaTop }
						: {
								side: "bottom",
								inset: safeAreaInsets.safeAreaBottom + (phoneBar ? PHONE_BAR_HEIGHT : 0),
							}
				}
				entries={[
					...setupChanges,
					...assistantAttentionEntries({
						t,
						dismissed: dismissedAttention,
						onReview: assistantPanel.show,
						conversations: activity.attention,
						onDismiss: (id) => setDismissedAttention((dismissed) => new Set([...dismissed, id])),
						activeConversationId:
							assistantPanel.open && assistantPanel.view.kind === "conversation"
								? assistantPanel.view.conversationId
								: (routeConversationId ?? null),
					}),
				]}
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
			{addingTracker && <AddTrackerDialog onClose={() => setAddingTracker(false)} />}
			<UsagePlaceContext value="search">
				<CommandCenter
					{...hostServices}
					open={searchOpen}
					catalog={catalog}
					onSignOut={signOut}
					onClose={() => setSearchOpen(false)}
					onNavigate={(href) => void navigate({ href, state: { ryotPlace: "search" } })}
					onAsk={(text) => {
						setSearchOpen(false);
						assistantPanel.ask(text);
					}}
				/>
			</UsagePlaceContext>
		</div>
	);
}

const destinationsState = (
	arrangement: { readonly data: unknown; readonly status: string; readonly refetch: () => void },
	items: readonly NavigationItem[],
): SidebarDestinations => {
	if (arrangement.data !== undefined) {
		return { items, status: "ready" };
	}
	return arrangement.status === "error"
		? { status: "error", retry: arrangement.refetch }
		: { status: "loading" };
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
