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

const optionClassName =
	"flex min-h-16 w-full items-center gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-left text-body font-medium text-text transition-colors duration-100 hover:bg-hover motion-reduce:transition-none";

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
			<section aria-labelledby={headingId} className="@container grid gap-3">
				<h2 id={headingId} className="text-title font-semibold text-balance text-text">
					{t(kernelMessage("client.home.welcome.title"))}
				</h2>
				<ul className="grid gap-2 @md:grid-cols-2 @3xl:grid-cols-3">
					{props.actions.map((action) => {
						const name = formatDisplayText(t, action.name);
						return (
							<li key={action.key} className="min-w-0">
								<ActionTarget
									action={action}
									numeric={props.numeric}
									className={optionClassName}
									label={t(kernelMessage("client.home.pinned.record", { name }))}
								>
									<AppIcon name={action.icon} className="shrink-0 text-text-muted" />
									<span className="min-w-0 flex-1 break-words">{name}</span>
								</ActionTarget>
							</li>
						);
					})}
					{props.readOnly ? null : (
						<li className="min-w-0">
							<HomeLink href="/assistant" className={optionClassName}>
								<AppIcon name="sparkles" className="shrink-0 text-text-muted" />
								<span className="grid min-w-0 flex-1">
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
						description={kernelMessage("client.home.import.description")}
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
	readonly description?: Message;
}) {
	const t = useT();
	return (
		<HomeLink href={props.href} className={rowClassName}>
			<AppIcon name={props.icon} className="shrink-0 text-text-muted" />
			<span className="grid min-w-0 flex-1">
				<span className="text-body font-medium text-text">{t(props.title)}</span>
				{props.description === undefined ? null : (
					<span className="text-label text-text-muted">{t(props.description)}</span>
				)}
			</span>
			<AppIcon name="chevron-right" className="shrink-0 text-text-subtle" />
		</HomeLink>
	);
}
