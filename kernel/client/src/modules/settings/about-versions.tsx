import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Row, RowGroup, StatusMessage } from "@ryot-io/plugin-ui-sdk";

import { SettingsSection } from "#/modules/settings/settings-section";
import { versionUrl } from "#/modules/settings/version-url";

type AboutVersionsProps = {
	readonly isLoading: boolean;
	readonly onRetry: () => void;
	readonly serverVersion: string | undefined;
};

export function AboutVersions(props: AboutVersionsProps) {
	const t = useT();
	return (
		<SettingsSection
			title={t(kernelMessage("client.settings.about.version.title"))}
			detail={t(kernelMessage("client.settings.about.version.detail"))}
		>
			<RowGroup>
				<VersionRow
					version={import.meta.env.RYOT_VERSION}
					label={t(kernelMessage("client.settings.about.version.client"))}
				/>
				<ServerVersion {...props} />
			</RowGroup>
		</SettingsSection>
	);
}

function VersionRow(props: { readonly label: string; readonly version: string }) {
	const url = versionUrl(props.version);
	return (
		<Row
			title={props.label}
			trailing={
				url === undefined ? (
					<span className="truncate font-mono text-label text-text">{props.version}</span>
				) : (
					<a
						href={url}
						target="_blank"
						rel="noreferrer"
						className="truncate font-mono text-label text-accent-text hover:underline"
					>
						{props.version}
					</a>
				)
			}
		/>
	);
}

function ServerVersion(props: AboutVersionsProps) {
	const t = useT();
	if (props.serverVersion !== undefined) {
		return (
			<VersionRow
				version={props.serverVersion}
				label={t(kernelMessage("client.settings.about.version.server"))}
			/>
		);
	}
	if (props.isLoading) {
		return (
			<div className="px-4 py-3">
				<StatusMessage tone="pending">
					{t(kernelMessage("client.settings.about.version.loading"))}
				</StatusMessage>
			</div>
		);
	}
	return (
		<div className="px-4 py-3">
			<StatusMessage
				tone="error"
				action={{ onClick: props.onRetry, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.settings.about.version.load-failed"))}
			</StatusMessage>
		</div>
	);
}
