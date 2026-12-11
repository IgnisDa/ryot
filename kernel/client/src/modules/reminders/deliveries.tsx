import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { paginationItems, useRyotInfiniteQuery } from "@ryot-io/plugin-client-sdk/react";
import { LoadMoreButton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { nextPageCursor } from "@ryot-io/ryotql/paging";
import clsx from "clsx";

import { RUN_LIST_POLL_MS, useRunPolling } from "#/modules/ui/run/use-run-polling";

import { reminderReasonMessages } from "./presentation";
import { reminderDeliveriesQuery } from "./service";

const statusLabels = {
	queued: kernelMessage("client.reminders.delivery.queued"),
	failed: kernelMessage("client.reminders.delivery.failed"),
	sending: kernelMessage("client.reminders.delivery.sending"),
	skipped: kernelMessage("client.reminders.delivery.skipped"),
	unknown: kernelMessage("client.reminders.delivery.unknown"),
	accepted: kernelMessage("client.reminders.delivery.accepted"),
};
const statusDots = {
	sending: "bg-info",
	failed: "bg-danger",
	skipped: "bg-warning",
	unknown: "bg-warning",
	accepted: "bg-success",
	queued: "bg-text-subtle",
};
const initialCursor: string | undefined = undefined;

export function ReminderDeliveries(props: {
	readonly reminderId: string;
	readonly processing: boolean;
}) {
	const t = useT();
	const query = useRyotInfiniteQuery(
		reminderDeliveriesQuery,
		{ reminderId: props.reminderId },
		{
			initialPageParam: initialCursor,
			getNextPageParam: nextPageCursor,
			getPageInput: (input, after: string | undefined) => ({ ...input, after, limit: 20 }),
		},
	);
	const items = paginationItems(
		query.pages,
		(page) => page.items,
		(row) => row.id,
	);
	useRunPolling({
		refresh: query.refetch,
		enabled: props.processing,
		intervalMs: RUN_LIST_POLL_MS,
	});
	return (
		<div
			aria-label={t(kernelMessage("client.reminders.channel-outcomes"))}
			className="grid gap-2 rounded-md bg-surface-2 px-3 py-2.5 text-label text-text"
		>
			{query.isPending ? (
				<StatusMessage tone="pending">
					{t(kernelMessage("client.reminders.delivery.loading"))}
				</StatusMessage>
			) : null}
			{query.isError ? (
				<StatusMessage
					tone="error"
					action={{ onClick: query.retry, label: t(kernelMessage("common.action.try-again")) }}
				>
					{t(kernelMessage("client.reminders.delivery.load-failed"))}
				</StatusMessage>
			) : null}
			{!query.isPending && items.length === 0 ? (
				<p className="text-text-muted">{t(kernelMessage("client.reminders.delivery.empty"))}</p>
			) : null}
			<ul className="grid gap-1.5">
				{items.map((row) => (
					<li key={row.id} className="flex items-center gap-2">
						<span
							aria-hidden="true"
							className={clsx("size-1.5 shrink-0 rounded-full", statusDots[row.status])}
						/>
						<span>
							{t(
								row.reason === null
									? kernelMessage("client.reminders.delivery.line", {
											status: statusLabels[row.status],
											channel: row.description || row.channel,
										})
									: kernelMessage("client.reminders.delivery.line-with-reason", {
											status: statusLabels[row.status],
											channel: row.description || row.channel,
											reason: reminderReasonMessages[row.reason],
										}),
							)}
						</span>
					</li>
				))}
			</ul>
			{query.hasNextPage ? (
				<LoadMoreButton
					onClick={() => query.fetchNextPage()}
					isFetchingNextPage={query.isFetchingNextPage}
					label={t(kernelMessage("client.reminders.delivery.load-more"))}
				/>
			) : null}
		</div>
	);
}
