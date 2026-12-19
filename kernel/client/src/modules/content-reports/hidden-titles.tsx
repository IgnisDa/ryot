import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, EmptyState, Row, RowGroup, Skeleton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";

import { hiddenEntitiesQuery, showEntityMutation } from "./service";

export function HiddenTitles() {
	const t = useT();
	const hidden = useRyotQuery(hiddenEntitiesQuery, undefined);
	const show = useRyotMutation(showEntityMutation);
	if (hidden.isPending) {
		return <Skeleton className="h-24" />;
	}
	if (hidden.data === undefined) {
		return (
			<StatusMessage
				tone="error"
				action={{ onClick: hidden.refetch, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.content-reports.hidden.load-failed"))}
			</StatusMessage>
		);
	}
	if (hidden.data.items.length === 0) {
		return (
			<EmptyState
				icon={<AppIcon size="xl" name="eye-off" />}
				title={t(kernelMessage("client.content-reports.hidden.empty-title"))}
				description={t(kernelMessage("client.content-reports.hidden.empty-detail"))}
			/>
		);
	}
	return (
		<div className="grid gap-3">
			{show.error !== null ? (
				<StatusMessage tone="error">
					{t(kernelMessage("client.content-reports.hidden.show-failed"))}
				</StatusMessage>
			) : null}
			<RowGroup>
				{hidden.data.items.map((item) => {
					const title = item.entityName || t(kernelMessage("client.content-reports.restricted"));
					return (
						<Row
							key={item.id}
							title={title}
							trailing={
								<Button
									variant="secondary"
									disabled={show.isPending}
									onClick={() => show.mutate(item.entityId)}
									aria-label={t(
										kernelMessage("client.content-reports.hidden.show-name", { name: title }),
									)}
								>
									{t(kernelMessage("client.content-reports.hidden.show"))}
								</Button>
							}
						/>
					);
				})}
			</RowGroup>
		</div>
	);
}
