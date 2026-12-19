import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createFileRoute } from "@tanstack/react-router";

import { HiddenTitles } from "#/modules/content-reports/hidden-titles";
import { SettingsFrame } from "#/modules/settings/settings-frame";

export const Route = createFileRoute("/_authenticated/settings/hidden-titles")({
	component: HiddenTitlesRoute,
});

function HiddenTitlesRoute() {
	const t = useT();
	return (
		<SettingsFrame
			backFallbackHref="/settings"
			title={t(kernelMessage("client.settings.section.hidden-titles"))}
		>
			<HiddenTitles />
		</SettingsFrame>
	);
}
