import { definitionKey, definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import type { Formatters } from "@ryot-io/i18n/formatters";
import type { Message } from "@ryot-io/i18n/message";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { IntegrationSummary } from "@ryot-io/ryotql-recipes/integrations";

import { importRunFailureDetail, importRunFailureNotice } from "#/modules/imports/run-presentation";
import { formatRelativeTime } from "#/modules/ui/date-time";

export type IntegrationProviderNames = ReadonlyMap<string, string>;

type IntegrationIdentity = {
	readonly provider: string;
	readonly name?: null | string;
	readonly pluginId: null | string;
};

const integrationProviderKey = (input: {
	readonly provider: string;
	readonly pluginId: null | string;
}) => definitionKey("integration-provider", definitionOwner(input.pluginId), input.provider);

const integrationProviderName = (
	integration: IntegrationIdentity,
	names: IntegrationProviderNames,
) => names.get(integrationProviderKey(integration)) ?? integration.provider;

export const integrationTitle = (
	integration: IntegrationIdentity,
	names: IntegrationProviderNames,
) => {
	const trimmed = integration.name?.trim();
	return trimmed === undefined || trimmed === ""
		? integrationProviderName(integration, names)
		: trimmed;
};

/** When a push integration last sent something isn't recorded, so it has no label. */
export const integrationSyncLabel = (
	formatters: Formatters,
	t: (message: Message) => Text,
	integration: Pick<IntegrationSummary, "lot" | "lastFinishedAt">,
	nowMs: number,
) => {
	if (integration.lastFinishedAt !== null) {
		return kernelMessage("client.integrations.sync.synced", {
			when: formatRelativeTime(formatters, t, integration.lastFinishedAt, nowMs),
		});
	}
	return integration.lot === "push"
		? undefined
		: kernelMessage("client.integrations.sync.never", { lot: integration.lot });
};

export const integrationProblem = ({ health }: Pick<IntegrationSummary, "health">) => {
	if (health.failures === 0) {
		return undefined;
	}
	return {
		reason:
			health.detail ??
			importRunFailureDetail(health.reason) ??
			importRunFailureNotice(health.reason).label,
		title: health.pausedItself
			? kernelMessage("client.integrations.problem.paused-itself")
			: kernelMessage("client.integrations.problem.failed", { count: health.failures }),
	};
};

export const integrationDeleteConfirmation = (
	integration: IntegrationIdentity,
	names: IntegrationProviderNames,
) =>
	kernelMessage("client.integrations.delete-detail", {
		title: integrationTitle(integration, names),
	});
