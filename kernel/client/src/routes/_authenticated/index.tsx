import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { buttonClassName, EmptyState } from "@ryot-io/plugin-ui-sdk";
import { createFileRoute } from "@tanstack/react-router";

import { AppScreen } from "#/modules/shell/app-screen";

export const Route = createFileRoute("/_authenticated/")({ component: NoWorkspaces });

function NoWorkspaces() {
	const t = useT();
	return (
		<AppScreen title={t(kernelMessage("client.route.no-workspaces.title"))}>
			<EmptyState
				title={t(kernelMessage("client.route.no-workspaces.heading"))}
				description={t(kernelMessage("client.route.no-workspaces.detail"))}
				action={
					<a href="/settings/account" className={buttonClassName("secondary", "sm")}>
						{t(kernelMessage("client.route.no-workspaces.account-settings"))}
					</a>
				}
			/>
		</AppScreen>
	);
}
