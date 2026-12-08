import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { buttonClassName } from "@ryot-io/plugin-ui-sdk";
import { createFileRoute } from "@tanstack/react-router";

import { AppScreen } from "#/modules/shell/app-screen";

export const Route = createFileRoute("/_authenticated/")({ component: NoWorkspaces });

function NoWorkspaces() {
	const t = useT();
	return (
		<AppScreen title={t(kernelMessage("client.route.no-workspaces.title"))}>
			<div className="grid justify-items-center gap-4 px-4 py-10 text-center">
				<p role="status" className="max-w-[44ch] text-body text-text-muted">
					{t(kernelMessage("client.route.no-workspaces.detail"))}
				</p>
				<a href="/settings/account" className={buttonClassName("secondary", "sm")}>
					{t(kernelMessage("client.route.no-workspaces.account-settings"))}
				</a>
			</div>
		</AppScreen>
	);
}
