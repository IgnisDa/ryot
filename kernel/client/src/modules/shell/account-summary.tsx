import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { MenuButton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { useSyncExternalStore } from "react";

import type { AuthSessionStore } from "#/modules/auth/service";
import { activateLink } from "#/modules/navigation/link-activation";
import { Avatar } from "#/modules/shell/avatar";

type AccountSummaryProps = {
	readonly active: boolean;
	readonly onSignOut: () => void;
	readonly session: AuthSessionStore;
	readonly onNavigate: () => void | Promise<void>;
};

export function AccountSummary(props: AccountSummaryProps) {
	const t = useT();
	const snapshot = useSyncExternalStore(
		props.session.subscribe,
		props.session.getSnapshot,
		props.session.getSnapshot,
	);
	if (snapshot.status !== "authenticated") {
		return null;
	}
	return (
		<div className="flex items-center gap-1">
			<a
				href="/settings"
				onClick={activateLink(props.onNavigate)}
				aria-current={props.active ? "page" : undefined}
				aria-label={t(kernelMessage("client.shell.account.open-settings"))}
				className={clsx(
					"flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 py-2",
					props.active ? "bg-nav-indicator" : "hover:bg-hover",
				)}
			>
				<Avatar name={snapshot.user.name} image={snapshot.user.image} />
				<span className="min-w-0 flex-1">
					<span className="block truncate text-body font-medium text-text">
						{snapshot.user.name}
					</span>
					<span className="block truncate text-label text-text-muted">{snapshot.user.email}</span>
				</span>
				<AppIcon name="settings" className="shrink-0 text-text-muted" />
			</a>
			<MenuButton
				label={t(kernelMessage("client.shell.account.options"))}
				items={[
					{
						icon: "logout",
						key: "sign-out",
						onSelect: props.onSignOut,
						label: t(kernelMessage("common.action.sign-out")),
					},
				]}
			/>
		</div>
	);
}
