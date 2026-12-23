import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { buttonClassName, EmptyState } from "@ryot-io/plugin-ui-sdk";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { AppScreen } from "#/modules/shell/app-screen";

const recoveryLinks = [
	{ to: "/trackers", label: kernelMessage("client.trackers.title") },
	{ to: "/settings/backups", label: kernelMessage("client.settings.section.backups") },
] as const;

export function ClientPageNotice(props: { readonly title: Message; readonly action?: ReactNode }) {
	const t = useT();
	return (
		<AppScreen title={t(props.title)}>
			<EmptyState
				action={
					props.action ?? (
						<Link to="/home" className={buttonClassName("secondary", "md")}>
							{t(kernelMessage("client.shell.home"))}
						</Link>
					)
				}
			/>
		</AppScreen>
	);
}

export function PageRecovery() {
	const t = useT();
	return (
		<div className="grid justify-items-center gap-3">
			<p className="max-w-xl text-center text-body text-text-muted">
				{t(kernelMessage("client.pages.recovery.detail"))}
			</p>
			<div className="flex flex-wrap justify-center gap-2">
				{recoveryLinks.map((link) => (
					<Link to={link.to} key={link.to} className={buttonClassName("secondary", "md")}>
						{t(link.label)}
					</Link>
				))}
			</div>
		</div>
	);
}
