import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, buttonClassName, Row, RowGroup, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { Link } from "@tanstack/react-router";

import { SettingsSection } from "#/modules/settings/settings-section";

export function AccountPasskeys(props: {
	readonly isDemo: boolean;
	readonly isLoading: boolean;
	readonly onRetry: () => void;
	readonly count: null | number | undefined;
	readonly onOpenNative: undefined | (() => void);
}) {
	const t = useT();
	if (props.isDemo || props.count === null) {
		return null;
	}

	return (
		<SettingsSection
			title={t(kernelMessage("client.settings.account.passkeys.title"))}
			detail={t(kernelMessage("client.settings.account.passkeys.detail"))}
		>
			<AccountPasskeysContent {...props} count={props.count} />
		</SettingsSection>
	);
}

function AccountPasskeysContent(
	props: Parameters<typeof AccountPasskeys>[0] & { readonly count: number | undefined },
) {
	const t = useT();
	if (props.count === undefined) {
		return props.isLoading ? (
			<StatusMessage tone="pending">
				{t(kernelMessage("client.settings.account.passkeys.loading"))}
			</StatusMessage>
		) : (
			<StatusMessage
				tone="error"
				action={{ onClick: props.onRetry, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.settings.account.passkeys.load-failed"))}
			</StatusMessage>
		);
	}

	return (
		<RowGroup>
			<Row
				title={t(kernelMessage("client.settings.account.passkeys.count", { count: props.count }))}
				trailing={
					props.onOpenNative ? (
						<Button type="button" variant="secondary" onClick={props.onOpenNative}>
							{t(kernelMessage("client.settings.account.passkeys.manage"))}
						</Button>
					) : (
						<Link
							to="/oauth/passkeys"
							search={{ from: "settings" }}
							className={buttonClassName("secondary", "md")}
						>
							{t(kernelMessage("client.settings.account.passkeys.manage"))}
						</Link>
					)
				}
			/>
		</RowGroup>
	);
}
