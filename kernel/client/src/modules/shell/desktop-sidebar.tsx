import clsx from "clsx";
import type { ReactNode } from "react";

import type { AuthSessionStore } from "#/modules/auth/service";
import { AccountSummary } from "#/modules/shell/account-summary";
import { SidebarNav, type SidebarNavProps } from "#/modules/shell/sidebar-nav";

type DesktopSidebarProps = Omit<SidebarNavProps, "showSearchShortcut"> & {
	readonly onSignOut: () => void;
	readonly editorPanel: ReactNode;
	readonly activeSettings: boolean;
	readonly session: AuthSessionStore;
	readonly shortcutsEnabled: boolean;
	readonly onNavigateSettings: () => void | Promise<void>;
};

export function DesktopSidebar({
	session,
	onSignOut,
	editorPanel,
	activeSettings,
	shortcutsEnabled,
	onNavigateSettings,
	...navigation
}: DesktopSidebarProps) {
	const editing = editorPanel !== null;
	return (
		<aside
			data-testid="desktop-sidebar"
			data-surface={editing ? undefined : "pine"}
			className={clsx(
				"ui-chrome hidden shrink-0 flex-col md:flex",
				editing ? "w-100 border-r border-border bg-bg" : "w-66",
			)}
		>
			{editing ? (
				editorPanel
			) : (
				<>
					<div className="min-h-0 flex-1 overflow-y-auto">
						<SidebarNav {...navigation} showSearchShortcut={shortcutsEnabled} />
					</div>

					<footer className="shrink-0 px-3 py-3">
						<AccountSummary
							session={session}
							onSignOut={onSignOut}
							active={activeSettings}
							onNavigate={onNavigateSettings}
						/>
					</footer>
				</>
			)}
		</aside>
	);
}
