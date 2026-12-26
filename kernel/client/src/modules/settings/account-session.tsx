import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import type { ReactNode } from "react";

import { SettingsSection } from "#/modules/settings/settings-section";

export function AccountSession(props: {
	readonly pending: boolean;
	readonly children: ReactNode;
	readonly onSignOut: () => void;
	readonly error: Message | undefined;
}) {
	const t = useT();
	return (
		<SettingsSection title={t(kernelMessage("client.settings.account.session.title"))}>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<Button
					type="button"
					variant="secondary"
					disabled={props.pending}
					onClick={props.onSignOut}
				>
					<AppIcon name="logout" />
					{t(
						props.pending
							? kernelMessage("client.settings.account.session.signing-out")
							: kernelMessage("common.action.sign-out"),
					)}
				</Button>
				{props.children}
			</div>
			{props.error !== undefined && (
				<StatusMessage tone="error">{formatDisplayText(t, props.error)}</StatusMessage>
			)}
		</SettingsSection>
	);
}
