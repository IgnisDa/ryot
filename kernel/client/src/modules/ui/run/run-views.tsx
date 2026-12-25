import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { Card } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import type { ReactNode } from "react";

import {
	type PresentedRunStatus,
	runStatusDisplay,
	type RunStatusTone,
} from "#/modules/ui/run/run-status";

const toneClassName: Record<RunStatusTone, string> = {
	info: "text-info",
	danger: "text-danger",
	success: "text-success",
	muted: "text-text-muted",
};

export function RunList(props: { readonly children: ReactNode }) {
	return <div className="divide-y divide-border border-y border-border">{props.children}</div>;
}

export function RunHistory(props: { readonly label: Text; readonly children: ReactNode }) {
	return (
		<section className="flex flex-col gap-2">
			<h2 className="text-label font-semibold text-text-muted">{props.label}</h2>
			{props.children}
		</section>
	);
}

/** The run in progress, above its history. */
export function LiveRunCard(props: {
	readonly title: string;
	readonly children: ReactNode;
	readonly status: PresentedRunStatus;
}) {
	const t = useT();
	const display = runStatusDisplay(props.status);
	return (
		<Card className="flex flex-col gap-3">
			<span className="flex items-center justify-between gap-3">
				<span className="min-w-0 flex-1 truncate text-body font-semibold text-text">
					{props.title}
				</span>
				<span
					className={clsx(
						"flex shrink-0 items-center gap-1 text-label font-medium",
						toneClassName[display.tone],
					)}
				>
					<AppIcon size="xs" name={display.icon} />
					{t(display.label)}
				</span>
			</span>
			{props.children}
		</Card>
	);
}

/** One history row's status, title, timing, and outcome; the caller supplies the row element. */
export function RunSummary(props: {
	readonly title?: string;
	readonly caption: string;
	readonly outcome: string;
	readonly status: PresentedRunStatus;
}) {
	return (
		<>
			<RunStatusGlyph status={props.status} />
			<span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-3">
				<span className="flex min-w-0 flex-1 flex-col gap-0.5">
					{props.title === undefined ? null : (
						<span className="truncate text-body font-medium text-text">{props.title}</span>
					)}
					<span className="truncate text-label text-text-muted">{props.caption}</span>
				</span>
				<span className="text-label tabular-nums text-text-muted sm:max-w-1/2 sm:text-right">
					{props.outcome}
				</span>
			</span>
		</>
	);
}

function RunStatusGlyph(props: { readonly status: PresentedRunStatus }) {
	const t = useT();
	const display = runStatusDisplay(props.status);
	return (
		<span role="img" className="shrink-0" aria-label={t(display.label)}>
			<AppIcon name={display.icon} className={toneClassName[display.tone]} />
		</span>
	);
}
