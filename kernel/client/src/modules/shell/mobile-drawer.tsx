import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Modal, ModalClose } from "@ryot-io/plugin-ui-sdk";
import { Effect } from "effect";
import type { RefObject } from "react";
import { flushSync } from "react-dom";

import type { AuthSessionStore } from "#/modules/auth/service";
import { impactHaptic } from "#/modules/device/haptics";
import { EDGE_SWIPE_WIDTH } from "#/modules/navigation/drawer-metrics";
import { AccountSummary } from "#/modules/shell/account-summary";
import { SidebarNav, type SidebarNavProps } from "#/modules/shell/sidebar-nav";

type MobileDrawerProps = Omit<SidebarNavProps, "showSearchShortcut"> & {
	readonly isPro: boolean;
	readonly isOpen: boolean;
	readonly drawerId: string;
	readonly onOpen: () => void;
	readonly onClose: () => void;
	readonly swipeToOpen: boolean;
	readonly activeSettings: boolean;
	readonly session: AuthSessionStore;
	readonly triggerRef: RefObject<null | HTMLElement>;
	readonly onNavigateSettings: () => void | Promise<void>;
};

export function MobileDrawer(props: MobileDrawerProps) {
	const t = useT();
	const closeThen = (operation: () => void | Promise<void>) => {
		flushSync(props.onClose);
		queueMicrotask(() => void operation());
	};

	return (
		<Modal
			kind="drawer"
			placement="left"
			open={props.isOpen}
			id={props.drawerId}
			onClose={props.onClose}
			triggerRef={props.triggerRef}
			containerClassName="ui-chrome md:hidden"
			label={t(kernelMessage("client.shell.sidebar.navigation"))}
			onSwipeOpen={() => {
				Effect.runFork(impactHaptic);
				props.onOpen();
			}}
			className="flex h-full w-[min(320px,82vw)] flex-col border-r border-border bg-surface pt-[max(env(safe-area-inset-top),1rem)] pb-[max(env(safe-area-inset-bottom),0.75rem)] text-text shadow-card"
			swipeArea={
				props.swipeToOpen ? (
					<div
						data-testid="edge-gesture"
						style={{ width: EDGE_SWIPE_WIDTH }}
						className="fixed inset-y-0 left-0 z-30 touch-pan-y md:hidden"
					/>
				) : undefined
			}
		>
			<ModalClose className="mr-3 self-end" label={t(kernelMessage("common.action.close"))} />
			<div className="min-h-0 flex-1 overflow-y-auto">
				<SidebarNav
					showSearchShortcut={false}
					activeKey={props.activeKey}
					manageApps={props.manageApps}
					appSwitcher={props.appSwitcher}
					activeFixed={props.activeFixed}
					destinations={props.destinations}
					onEdit={() => closeThen(props.onEdit)}
					onOpenSearch={() => closeThen(props.onOpenSearch)}
					onAddTracker={() => closeThen(props.onAddTracker)}
					onNavigate={(href) => closeThen(() => props.onNavigate(href))}
					assistant={{ ...props.assistant, onOpen: () => closeThen(props.assistant.onOpen) }}
				/>
			</div>

			<footer className="shrink-0 border-t border-border px-3 pt-3">
				<AccountSummary
					isPro={props.isPro}
					session={props.session}
					active={props.activeSettings}
					onNavigate={() => closeThen(props.onNavigateSettings)}
				/>
			</footer>
		</Modal>
	);
}
