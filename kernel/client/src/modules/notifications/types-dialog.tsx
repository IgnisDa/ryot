import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Dialog, RowGroup, StatusMessage, SwitchRow } from "@ryot-io/plugin-ui-sdk";
import type { NotificationChannelSummary } from "@ryot-io/ryotql-recipes/notification-channels";
import type { RefObject } from "react";

import { notificationChannelName } from "#/modules/notifications/channel-catalog";
import {
	notificationTypesQuery,
	updateNotificationChannelMutation,
} from "#/modules/notifications/service";
import {
	isNotificationTypeOn,
	notificationTypeGroups,
	withNotificationType,
} from "#/modules/notifications/type-choices";
import { LoadErrorState } from "#/modules/ui/load-error-state";

export function NotificationTypesDialog(props: {
	readonly onClose: () => void;
	readonly channel: NotificationChannelSummary;
	readonly triggerRef: RefObject<null | HTMLElement>;
}) {
	const t = useT();
	const types = useRyotQuery(notificationTypesQuery);
	const update = useRyotMutation(updateNotificationChannelMutation);
	const { id, channel, disabledTypes } = props.channel;

	return (
		<Dialog
			onClose={props.onClose}
			triggerRef={props.triggerRef}
			closeLabel={t(kernelMessage("common.action.close"))}
			title={t(
				kernelMessage("client.notifications.types.title", {
					name: formatDisplayText(t, notificationChannelName(channel)),
				}),
			)}
		>
			{types.isError && types.data === undefined && (
				<LoadErrorState
					onRetry={types.refetch}
					title={t(kernelMessage("client.notifications.types.load-failed"))}
					detail={t(kernelMessage("client.notifications.load-error.detail"))}
				/>
			)}
			{types.isPending && (
				<StatusMessage tone="pending" className="py-8 text-center">
					{t(kernelMessage("common.status.loading"))}
				</StatusMessage>
			)}
			{types.data !== undefined && (
				<div className="flex flex-col gap-5">
					{update.status === "error" && (
						<StatusMessage tone="error">
							{t(kernelMessage("client.notifications.types.save-failed"))}
						</StatusMessage>
					)}
					{notificationTypeGroups(types.data).map((group) => (
						<section className="flex flex-col gap-2" key={group.pluginId ?? "general"}>
							<h3 className="text-label font-semibold text-text-muted">{t(group.name)}</h3>
							<RowGroup>
								{group.types.map(({ name, type }) => (
									<SwitchRow
										key={type.slug}
										title={t(name)}
										disabled={update.isPending}
										checked={isNotificationTypeOn(disabledTypes, type)}
										onChange={(isOn) =>
											update.mutate({
												id,
												disabledTypes: withNotificationType(disabledTypes, type, isOn),
											})
										}
									/>
								))}
							</RowGroup>
						</section>
					))}
				</div>
			)}
		</Dialog>
	);
}
