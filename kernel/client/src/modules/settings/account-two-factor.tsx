import type { TwoFactorStatus } from "@ryot-io/contract/modules/account/schemas";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, buttonClassName, Row, RowGroup, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { Link } from "@tanstack/react-router";

import { SettingsSection } from "#/modules/settings/settings-section";

export function AccountTwoFactor(props: {
	readonly isDemo: boolean;
	readonly isLoading: boolean;
	readonly onRetry: () => void;
	readonly status: undefined | TwoFactorStatus;
	readonly onOpenNative: undefined | (() => void);
}) {
	const t = useT();
	if (props.isDemo || props.status?.available === false) {
		return null;
	}

	return (
		<SettingsSection
			title={t(kernelMessage("client.settings.account.two-factor.title"))}
			detail={t(kernelMessage("client.settings.account.two-factor.detail"))}
		>
			<AccountTwoFactorContent {...props} />
		</SettingsSection>
	);
}

function AccountTwoFactorContent(props: Parameters<typeof AccountTwoFactor>[0]) {
	const t = useT();
	if (props.status === undefined) {
		return props.isLoading ? (
			<StatusMessage tone="pending">
				{t(kernelMessage("client.settings.account.two-factor.loading"))}
			</StatusMessage>
		) : (
			<StatusMessage
				tone="error"
				action={{ onClick: props.onRetry, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.settings.account.two-factor.load-failed"))}
			</StatusMessage>
		);
	}

	return (
		<RowGroup>
			<Row
				title={t(kernelMessage("client.settings.account.two-factor.authenticator"))}
				description={t(
					props.status.enabled
						? kernelMessage("client.settings.account.two-factor.on")
						: kernelMessage("client.settings.account.two-factor.off"),
				)}
				trailing={
					props.onOpenNative ? (
						<Button type="button" variant="secondary" onClick={props.onOpenNative}>
							{t(kernelMessage("client.settings.account.two-factor.manage"))}
						</Button>
					) : (
						<Link
							to="/oauth/two-factor"
							search={{ from: "settings" }}
							className={buttonClassName("secondary", "md")}
						>
							{t(kernelMessage("client.settings.account.two-factor.manage"))}
						</Link>
					)
				}
			/>
		</RowGroup>
	);
}
