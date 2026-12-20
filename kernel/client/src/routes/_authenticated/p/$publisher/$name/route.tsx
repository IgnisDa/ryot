import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { EmptyState } from "@ryot-io/plugin-ui-sdk";
import { createFileRoute, Outlet } from "@tanstack/react-router";

import { ClientPageNotice } from "#/modules/pages/notice";
import type { ClientPagePreparation } from "#/modules/pages/preparation/prepare";
import { AppScreen } from "#/modules/shell/app-screen";

export const Route = createFileRoute("/_authenticated/p/$publisher/$name")({
	component: Outlet,
	notFoundComponent: PluginNotFound,
	errorComponent: () => (
		<ClientPageNotice title={kernelMessage("client.route.plugin.page-unavailable")} />
	),
});

export function PluginRoutePage({ preparation }: { readonly preparation: ClientPagePreparation }) {
	return preparation.kind === "ready" ? null : (
		<ClientPageNotice title={kernelMessage("client.route.plugin.page-not-found")} />
	);
}

function PluginNotFound() {
	const t = useT();
	return (
		<AppScreen title={t(kernelMessage("client.route.plugin.not-found"))}>
			<EmptyState description={t(kernelMessage("client.route.page-not-found.detail"))} />
		</AppScreen>
	);
}
