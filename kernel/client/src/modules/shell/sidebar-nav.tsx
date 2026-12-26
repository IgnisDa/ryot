import { formatDisplayText } from "@ryot-io/i18n/format";
import type { DisplayText } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { KERNEL_SHORTCUTS } from "@ryot-io/plugin-client-contract";
import { Button, ShortcutHint, Skeleton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { type ReactNode, useId, useState } from "react";

import { ASSISTANT_NAME } from "#/modules/assistant/presentation";
import {
	type AssistantMood,
	assistantMoodLabels,
	AssistantSprite,
} from "#/modules/assistant/sprite";
import { activateLink } from "#/modules/navigation/link-activation";
import { HOME_HREF, navigationGroups, type NavigationItem } from "#/modules/shell/destinations";

export type SidebarAssistant = {
	readonly attention: number;
	readonly onOpen: () => void;
	readonly mood: AssistantMood;
};

export type SidebarDestinations =
	| { readonly status: "loading" }
	| { readonly status: "error"; readonly retry: () => void }
	| { readonly status: "ready"; readonly items: readonly NavigationItem[] };

export type SidebarNavProps = {
	readonly onEdit: () => void;
	readonly homeActive: boolean;
	readonly appSwitcher: ReactNode;
	readonly onOpenSearch: () => void;
	readonly activeKey: null | string;
	readonly assistant: SidebarAssistant;
	readonly showSearchShortcut: boolean;
	readonly destinations: SidebarDestinations;
	readonly onNavigate: (href: string) => void;
};

type NavigationLinksProps = {
	readonly activeKey: null | string;
	readonly items: readonly NavigationItem[];
	readonly onNavigate: (href: string) => void;
};

export function SidebarNav(props: SidebarNavProps) {
	const t = useT();
	return (
		<nav
			className="flex flex-col gap-4 px-3 pt-4 pb-5"
			aria-label={t(kernelMessage("client.shell.sidebar.navigation"))}
		>
			{props.appSwitcher}
			<div className="flex flex-col gap-0.5">
				<SidebarLink
					icon="house"
					href={HOME_HREF}
					active={props.homeActive}
					onNavigate={props.onNavigate}
					name={kernelMessage("client.shell.home")}
				/>
			</div>
			<button
				type="button"
				onClick={props.onOpenSearch}
				aria-label={t(kernelMessage("client.shell.sidebar.open-command-center"))}
				aria-keyshortcuts={props.showSearchShortcut ? KERNEL_SHORTCUTS.commandCenter : undefined}
				className="flex min-h-8 items-center gap-2.5 rounded-md px-2.5 text-left transition-colors duration-100 hover:bg-hover motion-reduce:transition-none"
			>
				<AppIcon name="search" className="text-text-muted" />
				<span className="min-w-0 flex-1 text-body font-medium text-text-muted">
					{t(kernelMessage("common.action.search"))}
				</span>
				{props.showSearchShortcut && <ShortcutHint shortcut={KERNEL_SHORTCUTS.commandCenter} />}
			</button>

			<button
				type="button"
				onClick={props.assistant.onOpen}
				aria-keyshortcuts={props.showSearchShortcut ? KERNEL_SHORTCUTS.assistant : undefined}
				className="flex h-10 items-center gap-2 rounded-md px-1.5 text-left transition-colors duration-100 hover:bg-hover motion-reduce:transition-none"
			>
				<AssistantSprite className="w-7" mood={props.assistant.mood} />
				<span className="grid min-w-0 flex-1 leading-tight">
					<span className="text-body font-medium text-text">
						{t(kernelMessage("client.shell.sidebar.ask", { name: ASSISTANT_NAME }))}
					</span>
					{props.assistant.mood === "idle" ? null : (
						<span className="truncate text-micro font-medium text-accent-text">
							{props.assistant.attention > 1
								? t(
										kernelMessage("client.shell.sidebar.assistant-attention", {
											count: props.assistant.attention,
											status: assistantMoodLabels[props.assistant.mood],
										}),
									)
								: t(assistantMoodLabels[props.assistant.mood])}
						</span>
					)}
				</span>
				{props.showSearchShortcut && <ShortcutHint shortcut={KERNEL_SHORTCUTS.assistant} />}
			</button>

			<div className="flex flex-col gap-0.5 border-t border-border pt-3">
				<DestinationList {...props} />
				<button
					type="button"
					onClick={props.onEdit}
					className="flex min-h-8 items-center px-2.5 text-left text-label font-medium text-text-muted transition-colors duration-100 hover:text-text motion-reduce:transition-none"
				>
					{t(kernelMessage("client.shell.sidebar.edit-navigation"))}
				</button>
			</div>
		</nav>
	);
}

function NavigationLinks(props: NavigationLinksProps) {
	return (
		<div className="flex flex-col gap-0.5">
			{props.items.map((item) => (
				<SidebarLink
					key={item.key}
					href={item.href}
					icon={item.icon}
					name={item.name}
					onNavigate={props.onNavigate}
					active={props.activeKey === item.key}
				/>
			))}
		</div>
	);
}

function SidebarLink(props: {
	readonly href: string;
	readonly icon: string;
	readonly active: boolean;
	readonly name: DisplayText;
	readonly onNavigate: (href: string) => void;
}) {
	const t = useT();
	return (
		<a
			href={props.href}
			aria-current={props.active ? "page" : undefined}
			onClick={activateLink(() => props.onNavigate(props.href))}
			className={clsx(
				"flex min-h-8 items-center gap-2.5 rounded-md px-2.5 transition-colors duration-100 motion-reduce:transition-none",
				props.active ? "bg-nav-indicator" : "hover:bg-hover",
			)}
		>
			<AppIcon name={props.icon} className="text-text-muted" />
			<span
				className={clsx(
					"min-w-0 flex-1 truncate text-body font-medium",
					props.active ? "text-text" : "text-text-muted",
				)}
			>
				{formatDisplayText(t, props.name)}
			</span>
		</a>
	);
}

function DestinationList(props: SidebarNavProps) {
	const t = useT();
	const destinations = props.destinations;
	if (destinations.status === "loading") {
		return (
			<div aria-busy="true" className="flex flex-col gap-1.5 px-2.5 py-1">
				<Skeleton className="h-5" />
				<Skeleton className="h-5" />
				<Skeleton className="h-5" />
			</div>
		);
	}
	if (destinations.status === "error") {
		return (
			<div className="flex flex-col items-start gap-1 px-1 py-1">
				<p role="alert" className="px-1 text-label text-text-muted">
					{t(kernelMessage("client.shell.sidebar.load-failed"))}
				</p>
				<Button size="sm" variant="ghost" onClick={destinations.retry}>
					{t(kernelMessage("common.action.try-again"))}
				</Button>
			</div>
		);
	}
	return (
		<NavigationGroups
			items={destinations.items}
			activeKey={props.activeKey}
			onNavigate={props.onNavigate}
		/>
	);
}

/** The pages of a plugin people rarely open, folded until asked for or while one is open. */
function MoreLinks(props: { readonly active: boolean; readonly children: ReactNode }) {
	const t = useT();
	const contentId = useId();
	const [expanded, setExpanded] = useState(false);
	const open = expanded || props.active;
	return (
		<>
			<button
				type="button"
				aria-expanded={open}
				disabled={props.active}
				aria-controls={contentId}
				onClick={() => setExpanded(!expanded)}
				className="flex min-h-8 items-center gap-2.5 rounded-md px-2.5 text-left transition-colors duration-100 enabled:hover:bg-hover motion-reduce:transition-none"
			>
				<AppIcon
					name="chevron-right"
					className={clsx(
						"text-text-muted transition-transform duration-100 motion-reduce:transition-none",
						open && "rotate-90",
					)}
				/>
				<span className="min-w-0 flex-1 truncate text-body font-medium text-text-muted">
					{t(kernelMessage("client.shell.sidebar.more"))}
				</span>
			</button>
			<div id={contentId} hidden={!open}>
				{open ? props.children : null}
			</div>
		</>
	);
}

function NavigationGroups(props: NavigationLinksProps) {
	const t = useT();
	const id = useId();
	const groups = navigationGroups(props.items);
	if (groups.length === 0) {
		return null;
	}
	const links = (items: readonly NavigationItem[]) => (
		<NavigationLinks items={items} activeKey={props.activeKey} onNavigate={props.onNavigate} />
	);
	return (
		<div className="flex flex-col gap-4 pb-2">
			{groups.map((group) => {
				const headingId = `${id}-${group.key ?? "general"}`;
				return (
					<div
						role="group"
						key={group.key}
						className="flex flex-col gap-0.5"
						aria-labelledby={groups.length > 1 ? headingId : undefined}
					>
						{groups.length > 1 ? (
							<h2 id={headingId} className="px-2.5 pb-1 text-label font-semibold text-text-muted">
								{formatDisplayText(t, group.name ?? kernelMessage("client.shell.sidebar.general"))}
							</h2>
						) : null}
						{links(group.items)}
						{group.more.length === 0 ? null : (
							<MoreLinks active={group.more.some(({ key }) => key === props.activeKey)}>
								{links(group.more)}
							</MoreLinks>
						)}
					</div>
				);
			})}
		</div>
	);
}
