import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Formatters } from "@ryot-io/i18n/formatters";
import type { Message } from "@ryot-io/i18n/message";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, Notice } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";

import type { CaptureRecovery } from "#/modules/background-submissions/recovery";
import { useCaptureRecoveries } from "#/modules/background-submissions/tray";
import { formatAnswer } from "#/modules/trackers/records-answers";
import { AnswerList } from "#/modules/trackers/records-entry";

export const recoveredAnswers = (
	t: (message: Message) => Text,
	formatters: Formatters,
	recovery: CaptureRecovery,
) =>
	recovery.fields.flatMap((field) => {
		const value = formatAnswer(t, formatters, field, recovery.answers[field.id]);
		return value === null ? [] : [{ value, id: field.id, name: field.name }];
	});

export function PendingAnswers(props: { readonly onFind: (title: string) => void }) {
	const t = useT();
	const formatters = useFormatters();
	const { release, recoveries } = useCaptureRecoveries();
	if (recoveries.length === 0) {
		return null;
	}
	return (
		<Notice
			tone="warning"
			icon={<AppIcon name="circle-alert" />}
			title={t(kernelMessage("client.history.pending.title"))}
		>
			<p className="text-text-muted">{t(kernelMessage("client.history.pending.description"))}</p>
			<ul className="mt-1 divide-y divide-border">
				{recoveries.map((recovery) => {
					const title = formatDisplayText(t, recovery.title);
					return (
						<li key={recovery.id} className="grid gap-2 py-3 last:pb-1">
							<p className="font-semibold">
								{t(
									kernelMessage("client.history.pending.entry", {
										title,
										date: new Date(recovery.savedAt),
									}),
								)}
							</p>
							<AnswerList answers={recoveredAnswers(t, formatters, recovery)} />
							<div className="flex flex-wrap gap-2">
								<Button size="sm" variant="secondary" onClick={() => props.onFind(title)}>
									<AppIcon name="search" />
									{t(kernelMessage("client.history.pending.find"))}
								</Button>
								<Button size="sm" variant="ghost" onClick={() => release(recovery.id)}>
									{t(kernelMessage("client.personal.discard"))}
								</Button>
							</div>
						</li>
					);
				})}
			</ul>
		</Notice>
	);
}
