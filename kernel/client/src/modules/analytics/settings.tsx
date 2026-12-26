import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, Row, RowGroup } from "@ryot-io/plugin-ui-sdk";
import { useState } from "react";

import { SettingsSection } from "#/modules/settings/settings-section";

import { UsageDialog } from "./dialog";
import { PrivacyLink } from "./privacy-link";
import { useUsage } from "./usage";

export function UsageSettings() {
	const t = useT();
	const { usage, failed, status } = useUsage();
	const [open, setOpen] = useState(false);
	return (
		<SettingsSection title={t(kernelMessage("client.usage.privacy"))}>
			<RowGroup>
				{usage === null || (status === null && !failed) ? null : (
					<Row
						title={t(kernelMessage("client.usage.label"))}
						description={
							failed
								? undefined
								: t(
										status?.allowed
											? kernelMessage("client.usage.on")
											: kernelMessage("client.usage.off"),
									)
						}
						trailing={
							<Button variant="secondary" onClick={failed ? usage.refresh : () => setOpen(true)}>
								{t(
									failed
										? kernelMessage("common.action.try-again")
										: kernelMessage("client.usage.manage"),
								)}
							</Button>
						}
					/>
				)}
				<Row title={<PrivacyLink />} />
			</RowGroup>
			{open && usage !== null && status !== null ? (
				<UsageDialog usage={usage} status={status} onClose={() => setOpen(false)} />
			) : null}
		</SettingsSection>
	);
}
