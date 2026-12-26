import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createFileRoute } from "@tanstack/react-router";

import { HiddenItems } from "#/modules/content-reports/hidden-items";
import { SettingsFrame } from "#/modules/settings/settings-frame";

export const Route = createFileRoute("/_authenticated/settings/hidden-items")({
	component: HiddenItemsRoute,
});

function HiddenItemsRoute() {
	const t = useT();
	return (
		<SettingsFrame
			backFallbackHref="/settings"
			title={t(kernelMessage("client.settings.section.hidden-items"))}
		>
			<HiddenItems />
		</SettingsFrame>
	);
}
