import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, buttonClassName, Notice, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Link } from "@tanstack/react-router";

import { keepIntegrationsPausedMutation, selfPausedIntegrationsQuery } from "./service";

/** Tells someone that an integration stopped working, until they fix it or leave it paused. */
export function PausedIntegrationsNotice() {
	const t = useT();
	const paused = useRyotQuery(selfPausedIntegrationsQuery);
	const keep = useRyotMutation(keepIntegrationsPausedMutation);
	const integrations = paused.data ?? [];
	const first = integrations.at(0);
	if (first === undefined) {
		return null;
	}
	const fixClassName = buttonClassName("primary", "sm");
	const fix = t(kernelMessage("client.home.paused-integrations.fix"));
	const ownName = first.name?.trim() ?? "";
	const providerName = first.providerName === null ? first.provider : t(first.providerName);
	return (
		<Notice
			tone="warning"
			icon={<AppIcon name="circle-alert" />}
			title={t(
				kernelMessage("client.home.paused-integrations.title", {
					count: integrations.length,
					name: ownName === "" ? providerName : ownName,
				}),
			)}
			action={
				<div className="flex flex-wrap gap-2">
					{integrations.length === 1 ? (
						<Link
							className={fixClassName}
							params={{ integrationId: first.id }}
							to="/settings/integrations/$integrationId"
						>
							{fix}
						</Link>
					) : (
						<Link
							className={fixClassName}
							to="/settings/integrations"
							search={{ create: undefined }}
						>
							{fix}
						</Link>
					)}
					<Button
						size="sm"
						variant="secondary"
						loading={keep.isPending}
						onClick={() => keep.mutate(integrations.map(({ id }) => id))}
					>
						{t(kernelMessage("client.home.paused-integrations.keep"))}
					</Button>
				</div>
			}
		>
			{keep.error === null ? null : (
				<StatusMessage tone="error">
					{t(kernelMessage("client.integrations.list.pause-failed"))}
				</StatusMessage>
			)}
		</Notice>
	);
}
