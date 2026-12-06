import { useT } from "@ryot-app/i18n/react";
import { kernelMessage } from "@ryot-app/kernel-messages/message";
import { Button, StatusMessage } from "@ryot-app/plugin-ui-sdk";
import { AppIcon } from "@ryot-app/plugin-ui-sdk/icon";
import { Link } from "@tanstack/react-router";

import { SettingsSection } from "#/modules/settings/settings-section";

const manageClassName =
	"min-h-11 shrink-0 rounded-lg border border-border-strong px-4 py-2.5 font-semibold text-text";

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
				action={{ onClick: props.onRetry, label: t(kernelMessage("common.action.retry")) }}
			>
				{t(kernelMessage("client.settings.account.passkeys.load-failed"))}
			</StatusMessage>
		);
	}

	return (
		<div className="flex items-center gap-4 rounded-xl border border-border bg-surface p-4">
			<span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-text">
				<AppIcon size={20} name="key-round" />
			</span>
			<span className="min-w-0 flex-1">
				<span className="block font-semibold text-text">
					{t(kernelMessage("client.settings.account.passkeys.title"))}
				</span>
				<span className="block text-sm text-text-muted">
					{t(kernelMessage("client.settings.account.passkeys.count", { count: props.count }))}
				</span>
			</span>
			{props.onOpenNative ? (
				<Button type="button" variant="secondary" onClick={props.onOpenNative}>
					{t(kernelMessage("client.settings.account.passkeys.manage"))}
				</Button>
			) : (
				<Link to="/oauth/passkeys" className={manageClassName} search={{ from: "settings" }}>
					{t(kernelMessage("client.settings.account.passkeys.manage"))}
				</Link>
			)}
		</div>
	);
}
