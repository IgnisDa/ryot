import type {
	ApplicationArrangement,
	ApplicationDestination,
	ApplicationShortcut,
} from "@ryot-io/contract/modules/applications/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import clsx from "clsx";
import { type ReactNode, useId, useState } from "react";

import { useEdge } from "#/modules/shell/authenticated-shell-context";

import { AddShortcutDialog, type HomeAction } from "./add-shortcut";
import { HomeLink } from "./home-link";
import { LogShortcutSheet } from "./log-sheet";
import { pendingEntriesQuery } from "./service";

export type Arrangement = typeof ApplicationArrangement.Type;

export type PinnedAction = ApplicationDestination & {
	readonly tracker: NonNullable<ApplicationDestination["tracker"]>;
};

const trackerAction = (arrangement: Arrangement, key: string): readonly PinnedAction[] => {
	const destination = arrangement.catalog.find((candidate) => candidate.key === key);
	return destination?.tracker === undefined
		? []
		: [{ ...destination, tracker: destination.tracker }];
};

export const pinnedActions = (arrangement: Arrangement): readonly PinnedAction[] =>
	(arrangement.pinnedActions ?? []).flatMap((key) =>
		arrangement.active.includes(key) ? trackerAction(arrangement, key) : [],
	);

const suggestedFirst = (left: PinnedAction, right: PinnedAction) =>
	Number(right.tracker.suggested === true) - Number(left.tracker.suggested === true);

export const dailyActions = (arrangement: Arrangement): readonly PinnedAction[] =>
	arrangement.active.flatMap((key) => trackerAction(arrangement, key)).sort(suggestedFirst);

/** Every tracker a plugin offers, whether or not it is in the sidebar. */
export const pluginActions = (arrangement: Arrangement, packageId: string) =>
	arrangement.catalog
		.filter((destination) => destination.packageId === packageId)
		.flatMap(({ key }) => trackerAction(arrangement, key))
		.sort(suggestedFirst);

export function ActionTarget(props: {
	readonly label: string;
	readonly className: string;
	readonly children: ReactNode;
	readonly action: PinnedAction;
	readonly numeric: readonly HomeAction[];
}) {
	const { label, action, children, className } = props;
	const match = props.numeric.find(
		({ action: ref }) =>
			ref.installationId === action.installationId && ref.operationSlug === action.tracker.action,
	);
	if (!match) {
		return (
			<HomeLink aria-label={label} className={className} href={action.tracker.actionHref}>
				{children}
			</HomeLink>
		);
	}
	return (
		<QuickReading label={label} action={match} className={className}>
			{children}
		</QuickReading>
	);
}

export function DailyActions(props: {
	readonly compact: boolean;
	readonly numeric: readonly HomeAction[];
	readonly actions: readonly PinnedAction[];
}) {
	const t = useT();
	const headingId = useId();
	const { actions } = props;
	if (actions.length === 0) {
		return null;
	}
	const label = (action: PinnedAction) =>
		t(kernelMessage("client.home.pinned.log", { name: formatDisplayText(t, action.name) }));
	return (
		<section aria-labelledby={headingId} className="@container grid gap-3">
			<h2
				id={headingId}
				className={props.compact ? "sr-only" : "text-label font-semibold text-text-muted"}
			>
				{t(kernelMessage("client.home.journal.log"))}
			</h2>
			<ul
				aria-labelledby={headingId}
				className={clsx(
					"grid min-w-0 gap-x-5",
					props.compact ? "@xs:grid-cols-2" : "sm:grid-cols-2",
				)}
			>
				{actions.map((action) => (
					<li key={action.key} className="min-w-0 border-b border-border">
						<ActionTarget
							action={action}
							label={label(action)}
							numeric={props.numeric}
							className="group flex w-full min-h-12 items-center gap-3 py-2 text-start text-body font-medium break-words text-text hover:text-accent-text"
						>
							<AppIcon name={action.icon} className="shrink-0 text-text-muted" />
							<span className="min-w-0 flex-1">{formatDisplayText(t, action.name)}</span>
							{props.compact ? null : (
								<AppIcon size="sm" name="plus" className="shrink-0 text-accent-text" />
							)}
						</ActionTarget>
					</li>
				))}
			</ul>
		</section>
	);
}

function QuickReading(props: {
	readonly label: string;
	readonly className: string;
	readonly action: HomeAction;
	readonly children: ReactNode;
}) {
	const { compact } = useEdge();
	const [open, setOpen] = useState(false);
	const [shortcut, setShortcut] = useState<ApplicationShortcut>();
	const pending = useRyotQuery(pendingEntriesQuery);
	const close = () => setShortcut(undefined);
	return (
		<>
			<button
				type="button"
				aria-label={props.label}
				onClick={() => setOpen(true)}
				className={clsx(props.className, "text-left")}
			>
				{props.children}
			</button>
			{open ? (
				<AddShortcutDialog
					immediate
					failure={null}
					pending={false}
					readOnly={false}
					compact={compact}
					actions={[props.action]}
					onClose={() => setOpen(false)}
					onAdd={(action, optionId) => {
						setOpen(false);
						setShortcut({ action, optionId, id: createUuid() });
					}}
				/>
			) : null}
			{shortcut ? (
				<LogShortcutSheet
					onClose={close}
					onSaved={close}
					readOnly={false}
					compact={compact}
					shortcut={shortcut}
					title={props.action.title}
					onSettled={pending.refetch}
				/>
			) : null}
		</>
	);
}
