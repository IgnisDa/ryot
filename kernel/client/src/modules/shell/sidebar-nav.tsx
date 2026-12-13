import { formatDisplayText } from "@ryot-io/i18n/format";
import type { DisplayText } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { KERNEL_SHORTCUTS } from "@ryot-io/plugin-client-contract";
import {
	Button,
	Disclosure,
	DisclosurePanel,
	DisclosureTrigger,
	ShortcutHint,
	Skeleton,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import type { ReactNode } from "react";

import { ASSISTANT_NAME } from "#/modules/assistant/presentation";
import {
	type AssistantMood,
	assistantMoodLabels,
	AssistantSprite,
} from "#/modules/assistant/sprite";
import { activateLink } from "#/modules/navigation/link-activation";
import {
	HISTORY_HREF,
	HOME_HREF,
	type NavigationItem,
	type ShellNavigation,
} from "#/modules/shell/destinations";

export type SidebarAssistant = {
	readonly attention: number;
	readonly onOpen: () => void;
	readonly mood: AssistantMood;
};

export type SidebarDestinations =
	| { readonly status: "loading" }
	| (ShellNavigation & { readonly status: "ready" })
	| { readonly status: "error"; readonly retry: () => void };

export type SidebarNavProps = {
	readonly onEdit: () => void;
	readonly manageApps: ReactNode;
	readonly appSwitcher: ReactNode;
	readonly onAddTracker: () => void;
	readonly onOpenSearch: () => void;
	readonly activeKey: null | string;
	readonly assistant: SidebarAssistant;
	readonly showSearchShortcut: boolean;
	readonly destinations: SidebarDestinations;
	readonly onNavigate: (href: string) => void;
	readonly activeFixed: null | "home" | "history";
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
					onNavigate={props.onNavigate}
					active={props.activeFixed === "home"}
					name={kernelMessage("client.shell.home")}
				/>
				{props.destinations.status === "ready" && (
					<NavigationLinks
						activeKey={props.activeKey}
						onNavigate={props.onNavigate}
						items={props.destinations.primary}
					/>
				)}
				<SidebarLink
					icon="history"
					href={HISTORY_HREF}
					onNavigate={props.onNavigate}
					active={props.activeFixed === "history"}
					name={kernelMessage("client.shell.sidebar.history")}
				/>
			</div>
			<button
				type="button"
				onClick={props.onOpenSearch}
				aria-label={t(kernelMessage("client.shell.sidebar.open-command-center"))}
				aria-keyshortcuts={props.showSearchShortcut ? KERNEL_SHORTCUTS.commandCenter : undefined}
				className="flex h-8 items-center gap-2.5 rounded-md bg-surface-2 px-2.5 text-left transition-colors duration-100 hover:bg-surface-3 motion-reduce:transition-none"
			>
				<AppIcon name="search" className="text-text-muted" />
				<span className="min-w-0 flex-1 text-body text-text-subtle">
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

			<section className="flex flex-col gap-1">
				<header className="flex items-center gap-2 px-1">
					<h2 className="min-w-0 flex-1 truncate text-label font-semibold text-text-muted">
						{t(kernelMessage("client.shell.sidebar.pages"))}
					</h2>
					<button
						type="button"
						onClick={props.onEdit}
						className="rounded px-1.5 py-0.5 text-label font-medium text-text-muted hover:text-text"
						aria-label={t(
							kernelMessage("client.shell.sidebar.edit-section", {
								title: kernelMessage("client.shell.sidebar.pages"),
							}),
						)}
					>
						{t(kernelMessage("client.shell.sidebar.edit"))}
					</button>
				</header>
				<DestinationList {...props} />
				<button
					type="button"
					onClick={props.onAddTracker}
					className="flex min-h-8 items-center gap-2.5 rounded-md px-2.5 text-left text-text-muted transition-colors duration-100 hover:bg-hover hover:text-text motion-reduce:transition-none"
				>
					<AppIcon name="plus" />
					<span className="min-w-0 flex-1 truncate text-body font-medium">
						{t(kernelMessage("client.shell.sidebar.add-tracker"))}
					</span>
				</button>
			</section>
			{props.manageApps}
		</nav>
	);
}

function NavigationLinks(props: {
	readonly activeKey: null | string;
	readonly items: readonly NavigationItem[];
	readonly onNavigate: (href: string) => void;
}) {
	if (props.items.length === 0) {
		return null;
	}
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
	const moreOpen = destinations.more.some(({ key }) => key === props.activeKey);
	return (
		<>
			<NavigationLinks
				items={destinations.pages}
				activeKey={props.activeKey}
				onNavigate={props.onNavigate}
			/>
			{destinations.more.length > 0 && (
				<Disclosure defaultOpen={moreOpen} className="flex flex-col gap-0.5">
					<DisclosureTrigger
						variant="row"
						className="min-h-8 rounded-md px-2.5 text-text-muted transition-colors duration-100 hover:bg-hover hover:text-text motion-reduce:transition-none"
					>
						<span className="flex min-w-0 flex-1 items-center gap-2.5">
							<AppIcon name="more-horizontal" />
							<span className="min-w-0 flex-1 truncate text-body font-medium">
								{t(kernelMessage("client.shell.sidebar.more-pages"))}
							</span>
						</span>
					</DisclosureTrigger>
					<DisclosurePanel>
						<NavigationLinks
							items={destinations.more}
							activeKey={props.activeKey}
							onNavigate={props.onNavigate}
						/>
					</DisclosurePanel>
				</Disclosure>
			)}
		</>
	);
}
