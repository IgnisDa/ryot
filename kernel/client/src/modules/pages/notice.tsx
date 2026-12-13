import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { buttonClassName } from "@ryot-io/plugin-ui-sdk";
import { Link } from "@tanstack/react-router";

import { useClearClientPageDocument } from "#/modules/pages/documents/state";
import { AppScreen } from "#/modules/shell/app-screen";
import { StatusState } from "#/modules/ui/status-state";

const recoveryLinks = [
	{ to: "/trackers", label: kernelMessage("client.trackers.title") },
	{ to: "/history", label: kernelMessage("client.history.title") },
	{ to: "/settings/backups", label: kernelMessage("client.settings.section.backups") },
] as const;

export function ClientPageNotice(props: { readonly title: Message }) {
	const t = useT();
	useClearClientPageDocument();
	return (
		<AppScreen title={t(props.title)}>
			<StatusState className="py-16" action={<PageRecovery />} />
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
