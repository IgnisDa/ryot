import type {
	ApplicationArrangement,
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
import type { PinnedAction } from "./layout";
import { LogShortcutSheet } from "./log-sheet";
import { pendingEntriesQuery } from "./service";

const suggestedFirst = (left: PinnedAction, right: PinnedAction) =>
	Number(right.tracker.suggested === true) - Number(left.tracker.suggested === true);

export const dailyActions = (
	arrangement: typeof ApplicationArrangement.Type,
): readonly PinnedAction[] =>
	arrangement.active
		.flatMap((key) => {
			const destination = arrangement.catalog.find((candidate) => candidate.key === key);
			return destination?.tracker === undefined
				? []
				: [{ ...destination, tracker: destination.tracker }];
		})
		.sort(suggestedFirst);

const columns = (count: number) => {
	if (count === 1) {
		return "grid-cols-1";
	}
	return count === 2 || count === 4 ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-3";
};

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
			ref.installationId === action.installationId &&
			ref.operationSlug === action.tracker.captureOperation,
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
		t(kernelMessage("client.home.pinned.record", { name: formatDisplayText(t, action.name) }));
	return (
		<section className="grid gap-3" aria-labelledby={headingId}>
			<h2
				id={headingId}
				className={props.compact ? "sr-only" : "text-label font-semibold text-text-muted"}
			>
				{t(kernelMessage("client.home.record"))}
			</h2>
			{props.compact ? (
				<ul aria-labelledby={headingId} className="flex flex-wrap gap-2">
					{actions.map((action) => (
						<li key={action.key} className="min-w-0">
							<ActionTarget
								action={action}
								label={label(action)}
								numeric={props.numeric}
								className="group flex min-h-11 min-w-0 items-center gap-2 rounded-pill border border-border-card bg-surface py-2 ps-3 pe-3.5 transition-colors duration-100 hover:border-accent-border hover:bg-accent-soft motion-reduce:transition-none"
							>
								<AppIcon name={action.icon} className="shrink-0 text-accent-text" />
								<span className="min-w-0 text-label font-medium break-words text-text">
									{formatDisplayText(t, action.name)}
								</span>
								<AppIcon
									size="sm"
									name="plus"
									className="shrink-0 text-text-subtle transition-colors duration-100 group-hover:text-accent-text motion-reduce:transition-none"
								/>
							</ActionTarget>
						</li>
					))}
				</ul>
			) : (
				<ul aria-labelledby={headingId} className={clsx("grid gap-2.5", columns(actions.length))}>
					{actions.map((action, index) => (
						<li
							key={action.key}
							className={clsx(
								"min-w-0",
								actions.length > 1 &&
									actions.length % 2 === 1 &&
									index === actions.length - 1 &&
									"col-span-2 sm:col-span-1",
							)}
						>
							<ActionTarget
								action={action}
								label={label(action)}
								numeric={props.numeric}
								className="group grid h-full w-full min-h-20 content-between gap-3 rounded-xl border border-border-card bg-surface p-3.5 shadow-card transition-colors duration-100 hover:border-accent-border hover:bg-hover motion-reduce:transition-none"
							>
								<span className="flex items-start justify-between gap-2">
									<AppIcon size="lg" name={action.icon} className="shrink-0 text-accent-text" />
									<span
										aria-hidden="true"
										className="flex size-7 shrink-0 items-center justify-center rounded-pill border border-border text-text-muted transition-colors duration-100 group-hover:border-accent group-hover:bg-accent group-hover:text-accent-ink motion-reduce:transition-none"
									>
										<AppIcon size="sm" name="plus" />
									</span>
								</span>
								<span className="text-body font-semibold text-pretty break-words text-text">
									{formatDisplayText(t, action.name)}
								</span>
							</ActionTarget>
						</li>
					))}
				</ul>
			)}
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
					onAdd={(action, optionId, _name, presetId) => {
						setOpen(false);
						setShortcut({ action, optionId, id: createUuid(), ...(presetId ? { presetId } : {}) });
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
