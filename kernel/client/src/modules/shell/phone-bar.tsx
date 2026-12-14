import type { ApplicationArrangement } from "@ryot-io/contract/modules/applications/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { DisplayText } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Dialog } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { Fragment, useState } from "react";

import { DailyActions, dailyActions } from "#/modules/home/daily-actions";
import { homeQuery } from "#/modules/home/service";
import { activateLink } from "#/modules/navigation/link-activation";
import { HISTORY_HREF, HOME_HREF, type NavigationItem } from "#/modules/shell/destinations";

const cell = "flex min-w-0 flex-1 basis-0";

const control = "flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5";

const label = "max-w-20 truncate px-1 text-micro font-medium @sm:max-w-22";

export function PhoneBar(props: {
	readonly pathname: string;
	readonly homeActive: boolean;
	readonly historyActive?: boolean;
	readonly onOpenSearch: () => void;
	readonly activeKey: null | string;
	readonly onNavigate: (href: string) => void;
	readonly destinations: readonly NavigationItem[];
	readonly guided?: undefined | typeof ApplicationArrangement.Type;
}) {
	const t = useT();

	const actions = props.guided ? dailyActions(props.guided) : [];
	const quick = actions.length > 0;
	const links = quick ? props.destinations.slice(0, 2) : props.destinations;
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
				{links.map((destination, index) => (
					<Fragment key={destination.key}>
						<PhoneBarLink
							fit
							href={destination.href}
							icon={destination.icon}
							name={destination.name}
							onNavigate={props.onNavigate}
							active={props.activeKey === destination.key}
						/>
						{quick && index === 0 ? (
							<PhoneLogTrigger actions={actions} key={props.pathname} />
						) : null}
					</Fragment>
				))}
				{quick ? (
					<PhoneBarLink
						fit={false}
						icon="history"
						href={HISTORY_HREF}
						onNavigate={props.onNavigate}
						active={!!props.historyActive}
						name={kernelMessage("client.shell.sidebar.history")}
					/>
				) : (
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
				)}
			</ul>
		</nav>
	);
}

function PhoneLog({
	close,
	actions,
}: {
	readonly close: () => void;
	readonly actions: ReturnType<typeof dailyActions>;
}) {
	const t = useT();
	const home = useRyotQuery(homeQuery);
	return (
		<Dialog
			onClose={close}
			placement="sheet"
			title={t(kernelMessage("client.home.journal.log"))}
			closeLabel={t(kernelMessage("common.action.close"))}
		>
			<DailyActions compact actions={actions} numeric={home.data?.actions ?? []} />
		</Dialog>
	);
}

function PhoneLogTrigger({ actions }: { readonly actions: ReturnType<typeof dailyActions> }) {
	const t = useT();
	const [logging, setLogging] = useState(false);
	return (
		<li className={cell}>
			<button
				type="button"
				className={control}
				onClick={() => setLogging(true)}
				aria-label={t(kernelMessage("client.home.record"))}
			>
				<span className="grid size-11 place-items-center rounded-pill bg-accent text-accent-ink">
					<AppIcon size="lg" name="plus" />
				</span>
			</button>
			{logging ? <PhoneLog actions={actions} close={() => setLogging(false)} /> : null}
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
				className={clsx(control, props.active ? "text-accent-text" : "text-text-muted")}
			>
				<AppIcon name={props.icon} />
				<span className={label}>{formatDisplayText(t, props.name)}</span>
			</a>
		</li>
	);
}
