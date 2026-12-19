import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { RowGroup } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { useId } from "react";

import { ASSISTANT_NAME } from "#/modules/assistant/presentation";

import type { HomeAction } from "./add-shortcut";
import { ActionTarget, type PinnedAction } from "./daily-actions";
import { HomeLink } from "./home-link";

const rowClassName =
	"flex min-h-14 w-full items-center gap-4 px-4 py-3 text-left transition-colors duration-100 hover:bg-hover motion-reduce:transition-none";

export function GetStarted(props: {
	readonly readOnly: boolean;
	readonly numeric: readonly HomeAction[];
	readonly actions: readonly PinnedAction[];
}) {
	const t = useT();
	const headingId = useId();
	const elsewhereId = useId();
	return (
		<div className="grid gap-6">
			<section className="grid gap-3" aria-labelledby={headingId}>
				<h2 id={headingId} className="font-display text-title text-balance text-text">
					{t(kernelMessage("client.home.welcome.title"))}
				</h2>
				<RowGroup>
					<ul className="divide-y divide-border">
						{props.actions.map((action) => {
							const name = formatDisplayText(t, action.name);
							return (
								<li key={action.key} className="min-w-0">
									<ActionTarget
										action={action}
										numeric={props.numeric}
										className={rowClassName}
										label={t(kernelMessage("client.home.pinned.record", { name }))}
									>
										<AppIcon name={action.icon} className="shrink-0 text-text-muted" />
										<span className="min-w-0 flex-1 text-body font-medium break-words text-text">
											{name}
										</span>
									</ActionTarget>
								</li>
							);
						})}
						{props.readOnly ? null : (
							<li className="min-w-0">
								<HomeLink href="/assistant" className={rowClassName}>
									<AppIcon name="sparkles" className="shrink-0 text-text-muted" />
									<span className="grid min-w-0 flex-1 text-body font-medium text-text">
										{t(kernelMessage("client.home.welcome.other"))}
										<span className="text-label font-normal text-text-muted">
											{t(
												kernelMessage("client.home.welcome.other.description", {
													name: ASSISTANT_NAME,
												}),
											)}
										</span>
									</span>
								</HomeLink>
							</li>
						)}
					</ul>
				</RowGroup>
			</section>
			<section className="grid gap-3" aria-labelledby={elsewhereId}>
				<h2 id={elsewhereId} className="text-label font-semibold text-text-muted">
					{t(kernelMessage("client.home.welcome.elsewhere"))}
				</h2>
				<RowGroup>
					<MoreLink
						icon="download"
						href="/settings/import-data"
						title={kernelMessage("client.home.import")}
					/>
					<MoreLink
						icon="archive"
						href="/settings/backups"
						title={kernelMessage("client.home.restore")}
					/>
				</RowGroup>
			</section>
		</div>
	);
}

function MoreLink(props: {
	readonly icon: string;
	readonly href: string;
	readonly title: Message;
}) {
	const t = useT();
	return (
		<HomeLink href={props.href} className={rowClassName}>
			<AppIcon name={props.icon} className="shrink-0 text-text-muted" />
			<span className="min-w-0 flex-1 text-body font-medium text-text">{t(props.title)}</span>
			<AppIcon name="chevron-right" className="shrink-0 text-text-muted" />
		</HomeLink>
	);
}
