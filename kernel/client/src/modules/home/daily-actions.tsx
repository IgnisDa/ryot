import type { ApplicationArrangement } from "@ryot-io/contract/modules/applications/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { useId } from "react";

import { HomeLink } from "./home-link";
import type { PinnedAction } from "./layout";

const DAILY_ACTION_LIMIT = 6;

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
		.sort(suggestedFirst)
		.slice(0, DAILY_ACTION_LIMIT);

const columns = (count: number) => {
	if (count === 1) {
		return "grid-cols-1";
	}
	return count === 2 || count === 4 ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-3";
};

export function DailyActions(props: {
	readonly compact: boolean;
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
							<HomeLink
								aria-label={label(action)}
								href={action.tracker.actionHref}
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
							</HomeLink>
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
							<HomeLink
								aria-label={label(action)}
								href={action.tracker.actionHref}
								className="group grid h-full min-h-20 content-between gap-3 rounded-xl border border-border-card bg-surface p-3.5 shadow-card transition-colors duration-100 hover:border-accent-border hover:bg-hover motion-reduce:transition-none"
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
							</HomeLink>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
