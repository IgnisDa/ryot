import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createFileRoute } from "@tanstack/react-router";

import { AuthService } from "#/modules/auth/service";
import { useIsDemoSession } from "#/modules/demo-protection";
import { usePluginCatalog } from "#/modules/plugins/catalog/provider";
import { PublicationsManager } from "#/modules/publications/manager";
import { SettingsFrame } from "#/modules/settings/settings-frame";

export const Route = createFileRoute("/_authenticated/settings/publications")({
	component: PublicationsRoute,
});

function PublicationsRoute() {
	const t = useT();
	const { server, runtime } = Route.useRouteContext();
	const disabled = useIsDemoSession(runtime.runSync(AuthService).session(server));
	const { catalog } = usePluginCatalog();
	return (
		<SettingsFrame
			backFallbackHref="/settings"
			title={t(kernelMessage("client.settings.section.publications"))}
		>
			<PublicationsManager catalog={catalog} serverUrl={server} disabled={disabled} />
		</SettingsFrame>
	);
}
