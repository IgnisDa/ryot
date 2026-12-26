import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, Notice, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { useState } from "react";

import { unseenReleaseNotesQuery } from "#/modules/release-notes/service";

import { UsageDialog, useUsageChoice } from "./dialog";
import { type Usage, type UsageStatus, useUsage } from "./usage";

/** Asks once whether to share usage statistics, when nothing else is asking for attention. */
export function UsageNotice() {
	const { usage, status } = useUsage();
	const notes = useRyotQuery(unseenReleaseNotesQuery, {});
	const waiting = notes.isPending || (notes.data?.releases ?? []).length > 0;
	return usage === null || status?.ask !== true || waiting ? null : (
		<UsageQuestion usage={usage} status={status} />
	);
}

function UsageQuestion({ usage, status }: { readonly usage: Usage; readonly status: UsageStatus }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const { failed, saving, choose } = useUsageChoice(usage, status);
	const close = () => setOpen(false);
	return (
		<Notice
			tone="info"
			icon={<AppIcon name="chart-column" />}
			title={t(kernelMessage("client.usage.card.title"))}
			action={
				<div className="flex flex-wrap gap-2">
					<Button size="sm" disabled={saving} onClick={() => setOpen(true)}>
						{t(kernelMessage("client.usage.card.review"))}
					</Button>
					<Button
						size="sm"
						loading={saving}
						variant="secondary"
						onClick={() => choose(false, null, close)}
					>
						{t(kernelMessage("client.usage.decline"))}
					</Button>
				</div>
			}
		>
			<p>{t(kernelMessage("client.usage.card.detail"))}</p>
			{failed ? (
				<StatusMessage tone="error">{t(kernelMessage("client.usage.failed"))}</StatusMessage>
			) : null}
			{open ? <UsageDialog usage={usage} status={status} onClose={close} /> : null}
		</Notice>
	);
}
