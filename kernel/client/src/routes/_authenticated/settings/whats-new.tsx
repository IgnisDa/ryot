import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createFileRoute } from "@tanstack/react-router";

import { ReleaseHistory } from "#/modules/release-notes/history";
import { SettingsFrame } from "#/modules/settings/settings-frame";

export const Route = createFileRoute("/_authenticated/settings/whats-new")({
	component: WhatsNewRoute,
});

function WhatsNewRoute() {
	const t = useT();
	return (
		<SettingsFrame
			backFallbackHref="/settings"
			title={t(kernelMessage("client.release-notes.title"))}
		>
			<ReleaseHistory />
		</SettingsFrame>
	);
}
