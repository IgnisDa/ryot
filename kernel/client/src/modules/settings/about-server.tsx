import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Row, RowGroup } from "@ryot-io/plugin-ui-sdk";

import type { ServerOrigin } from "#/api/origin";
import { SettingsSection } from "#/modules/settings/settings-section";

export function AboutServer(props: { readonly server: ServerOrigin }) {
	const t = useT();
	return (
		<SettingsSection
			title={t(kernelMessage("client.settings.about.server.title"))}
			detail={t(kernelMessage("client.settings.about.server.detail"))}
		>
			<RowGroup>
				<Row
					title={<span className="block truncate">{props.server}</span>}
					description={t(kernelMessage("client.settings.about.server.note"))}
				/>
			</RowGroup>
		</SettingsSection>
	);
}
