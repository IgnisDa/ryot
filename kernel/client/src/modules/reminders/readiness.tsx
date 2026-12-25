import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, Notice, Row, RowGroup, Skeleton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Link } from "@tanstack/react-router";

import { reminderReadinessQuery } from "./service";

const warningIcon = <AppIcon name="circle-alert" />;

/** Says that the server sends nothing, however many channels someone adds. */
export function DeliveryOffNotice() {
	const t = useT();
	const { data } = useRyotQuery(reminderReadinessQuery, undefined);
	return data === undefined || data.configuration.deliveryEnabled ? null : (
		<Notice tone="warning" icon={warningIcon}>
			{t(kernelMessage("client.route.settings.notification-channels.delivery-off"))}
		</Notice>
	);
}

export function ReminderReadiness() {
	const t = useT();
	const query = useRyotQuery(reminderReadinessQuery, undefined);
	const result = query.data;
	return (
		<section
			className="grid gap-2"
			aria-label={t(kernelMessage("client.reminders.readiness.delivery"))}
		>
			{query.isPending ? <Skeleton className="h-5" /> : null}
			{query.isError ? (
				<Notice
					tone="warning"
					icon={warningIcon}
					action={
						<Button size="sm" variant="secondary" onClick={query.refetch}>
							{t(kernelMessage("common.action.try-again"))}
						</Button>
					}
				>
					{t(kernelMessage("client.reminders.readiness.check-failed"))}
				</Notice>
			) : null}
			{result ? (
				<>
					{!result.configuration.dispatchersEnabled ? (
						<Notice tone="warning" icon={warningIcon}>
							{t(kernelMessage("client.reminders.readiness.processing-disabled"))}
						</Notice>
					) : null}
					{!result.configuration.deliveryEnabled ? (
						<Notice tone="warning" icon={warningIcon}>
							{t(kernelMessage("client.reminders.readiness.delivery-disabled"))}
						</Notice>
					) : null}
					{result.channels.enabledChannels === 0 ? (
						<RowGroup>
							<Row
								description={t(kernelMessage("client.reminders.readiness.no-channels"))}
								title={t(kernelMessage("client.settings.section.notification-channels"))}
								trailing={
									<Link
										search={{ create: undefined }}
										to="/settings/notification-channels"
										className="touch-target relative shrink-0 text-label font-medium text-accent-text hover:underline"
									>
										{t(kernelMessage("client.reminders.readiness.manage"))}
									</Link>
								}
							/>
						</RowGroup>
					) : null}
					<p className="text-label text-text-muted">
						{t(kernelMessage("client.reminders.readiness.schedule-note"))}
					</p>
				</>
			) : null}
		</section>
	);
}
