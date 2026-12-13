import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { DisplayText } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";

import { activateLink } from "#/modules/navigation/link-activation";
import { HOME_HREF } from "#/modules/shell/destinations";

const PHONE_BAR_DESTINATIONS = 3;

const cell = "flex min-w-0 flex-1 basis-0";

const control = "flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5";

const label = "max-w-20 truncate px-1 text-micro font-medium @sm:max-w-22";

export function PhoneBar(props: {
	readonly homeActive: boolean;
	readonly onOpenSearch: () => void;
	readonly activeKey: null | string;
	readonly onNavigate: (href: string) => void;
	readonly destinations: readonly ApplicationDestination[];
}) {
	const t = useT();
	return (
		<nav
			data-testid="phone-bar"
			aria-label={t(kernelMessage("client.shell.phone-bar"))}
			className="ui-chrome @container shrink-0 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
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
				{props.destinations.slice(0, PHONE_BAR_DESTINATIONS).map((destination) => (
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
				<li className={cell}>
					<button
						type="button"
						onClick={props.onOpenSearch}
						className={clsx(control, "text-text-muted")}
					>
						<AppIcon name="search" />
						<span className={label}>{t(kernelMessage("common.action.search"))}</span>
					</button>
				</li>
			</ul>
		</nav>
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
				className={clsx(control, props.active ? "text-accent-text" : "text-text-muted")}
			>
				<AppIcon name={props.icon} />
				<span className={label}>{formatDisplayText(t, props.name)}</span>
			</a>
		</li>
	);
}
