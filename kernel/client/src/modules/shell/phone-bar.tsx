import { formatDisplayText } from "@ryot-io/i18n/format";
import type { DisplayText } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";

import { activateLink } from "#/modules/navigation/link-activation";
import { HOME_HREF, type NavigationItem } from "#/modules/shell/destinations";

/** What the bar takes above the safe area, for content that floats over the page. */
export const PHONE_BAR_HEIGHT = 56;

const cell = "flex min-w-0 flex-1 basis-0";

const control = "flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5";

const label = "max-w-20 truncate px-1 text-micro font-medium @sm:max-w-22";

export function PhoneBar(props: {
	readonly homeActive: boolean;
	readonly onOpenMore: () => void;
	readonly onOpenSearch: () => void;
	readonly activeKey: null | string;
	readonly onNavigate: (href: string) => void;
	readonly destinations: readonly NavigationItem[];
}) {
	const t = useT();
	return (
		<nav
			data-surface="pine"
			data-testid="phone-bar"
			aria-label={t(kernelMessage("client.shell.phone-bar"))}
			className="ui-chrome @container shrink-0 pb-[env(safe-area-inset-bottom)] md:hidden"
		>
			<ul className="flex h-14 items-stretch">
				<PhoneBarLink
					fit={false}
					icon="house"
					href={HOME_HREF}
					active={props.homeActive}
					onNavigate={props.onNavigate}
					name={kernelMessage("client.shell.home")}
				/>
				{props.destinations.map((destination) => (
					<PhoneBarLink
						fit
						key={destination.key}
						href={destination.href}
						icon={destination.icon}
						name={destination.name}
						onNavigate={props.onNavigate}
						active={props.activeKey === destination.key}
					/>
				))}
				<PhoneBarButton
					icon="search"
					onClick={props.onOpenSearch}
					name={kernelMessage("common.action.search")}
				/>
				<PhoneBarButton
					icon="menu"
					onClick={props.onOpenMore}
					name={kernelMessage("client.shell.phone-bar.more")}
				/>
			</ul>
		</nav>
	);
}

function PhoneBarButton(props: {
	readonly icon: string;
	readonly name: DisplayText;
	readonly onClick: () => void;
}) {
	const t = useT();
	return (
		<li className={cell}>
			<button type="button" onClick={props.onClick} className={clsx(control, "text-text-muted")}>
				<AppIcon name={props.icon} />
				<span className={label}>{formatDisplayText(t, props.name)}</span>
			</button>
		</li>
	);
}

function PhoneBarLink(props: {
	readonly href: string;
	readonly icon: string;
	readonly fit: boolean;
	readonly active: boolean;
	readonly name: DisplayText;
	readonly onNavigate: (href: string) => void;
}) {
	const t = useT();
	return (
		<li className={clsx(cell, props.fit && "min-w-fit")}>
			<a
				href={props.href}
				aria-current={props.active ? "page" : undefined}
				onClick={activateLink(() => props.onNavigate(props.href))}
				className={clsx(control, props.active ? "text-text" : "text-text-muted")}
			>
				<span
					className={clsx(
						"flex h-7 w-12 items-center justify-center rounded-pill",
						props.active && "bg-nav-indicator",
					)}
				>
					<AppIcon name={props.icon} />
				</span>
				<span className={label}>{formatDisplayText(t, props.name)}</span>
			</a>
		</li>
	);
}
