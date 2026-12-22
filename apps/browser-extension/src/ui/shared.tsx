import type { BrowserIntegration } from "@ryot-io/contract/modules/browser-sources/connection";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { Notice } from "@ryot-io/plugin-ui-sdk";

import logo from "../assets/icon.png";
import type { ExtensionStatus } from "../engine/controls";
import { extensionMessage } from "./messages";

export const Logo = () => (
	<span
		aria-hidden="true"
		className="size-8 bg-brand"
		style={{ mask: `url("${logo}") center / contain no-repeat` }}
	/>
);

const blockedReasons = {
	"entitlement-required": "pro",
	"integrations-disabled": "account",
	"integration-disabled": "integration",
} as const;

export const blockedMessage = (reason: NonNullable<BrowserIntegration["blocked"]>) =>
	extensionMessage("page.blocked", { reason: blockedReasons[reason] });

export const useIntegrationTitle = () => {
	const t = useT();
	return (integration: BrowserIntegration) =>
		formatDisplayText(t, integration.name ?? integration.provider);
};

/** Why nothing reaches Ryot, if something is wrong. */
export const Problems = ({ problem, compatibility }: ExtensionStatus) => {
	const t = useT();
	if (compatibility.code === "client-update-required") {
		return (
			<Notice tone="danger" title={t(extensionMessage("update.client.title"))}>
				{t(extensionMessage("update.client.description"))}
			</Notice>
		);
	}
	if (compatibility.code === "server-update-required") {
		return (
			<Notice tone="danger" title={t(extensionMessage("update.server.title"))}>
				{t(extensionMessage("update.server.description", { release: compatibility.release }))}
			</Notice>
		);
	}
	return problem === "unreachable" ? (
		<Notice tone="warning" title={t(extensionMessage("problem.unreachable.title"))}>
			{t(extensionMessage("problem.unreachable.description"))}
		</Notice>
	) : null;
};
