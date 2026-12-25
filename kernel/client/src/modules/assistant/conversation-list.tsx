import type { AssistantConversationStatus } from "@ryot-io/contract/modules/assistant/schemas";
import type { Message } from "@ryot-io/i18n/message";
import { useFormatters, useRichText, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { paginationItems, useNow, useRyotInfiniteQuery } from "@ryot-io/plugin-client-sdk/react";
import { LoadMoreButton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { nextPageCursor } from "@ryot-io/ryotql/paging";
import { Link } from "@tanstack/react-router";
import clsx from "clsx";

import { formatRelativeTime, RELATIVE_TIME_REFRESH_MS } from "#/modules/ui/date-time";

import { ASSISTANT_NAME, conversationTitle } from "./presentation";
import { conversationsQuery } from "./service";
import { AssistantSprite, conversationMood } from "./sprite";

const initialCursor: string | undefined = undefined;
const statuses = {
	failed: {
		className: "text-danger",
		label: kernelMessage("client.assistant.conversations.status.failed"),
	},
	"awaiting-input": {
		className: "text-info",
		label: kernelMessage("client.assistant.activity.needs-answer"),
	},
	working: {
		className: "text-accent-text",
		label: kernelMessage("client.assistant.conversations.status.working"),
	},
	"awaiting-approval": {
		className: "text-warning",
		label: kernelMessage("client.assistant.conversations.status.awaiting-approval"),
	},
} as const satisfies Record<
	Exclude<AssistantConversationStatus, "idle">,
	{ readonly label: Message; readonly className: string }
>;

export function useAssistantConversations() {
	const conversations = useRyotInfiniteQuery(
		conversationsQuery,
		{},
		{
			initialPageParam: initialCursor,
			getNextPageParam: nextPageCursor,
			getPageInput: (_input, after: string | undefined) => ({ after }),
		},
	);
	const items = paginationItems(
		conversations.pages,
		(page) => page.items,
		(item) => item.id,
	);
	return {
		items,
		conversations,
		isEmpty: items.length === 0 && !conversations.isPending && !conversations.isError,
	};
}

export function AssistantConversationList(props: {
	readonly compact: boolean;
	readonly activeId: null | string;
}) {
	const t = useT();
	const richText = useRichText(kernelMessage);
	const formatters = useFormatters();
	const nowMs = useNow(RELATIVE_TIME_REFRESH_MS);
	const { items, isEmpty, conversations } = useAssistantConversations();
	return (
		<nav
			className="grid content-start gap-0.5"
			aria-label={t(kernelMessage("client.assistant.conversations.label"))}
		>
			{conversations.isError ? (
				<StatusMessage
					tone="error"
					action={{
						onClick: conversations.refetch,
						label: t(kernelMessage("common.action.try-again")),
					}}
				>
					{t(kernelMessage("client.assistant.conversations.load-failed"))}
				</StatusMessage>
			) : null}
			{isEmpty ? (
				<p className="px-2.5 py-4 text-label text-text-muted">
					{t(kernelMessage("client.assistant.conversations.empty", { name: ASSISTANT_NAME }))}
				</p>
			) : null}
			{items.map((item) => {
				const status = item.status === "idle" ? null : statuses[item.status];
				const when = formatRelativeTime(formatters, t, item.updatedAt, nowMs);
				return (
					<Link
						key={item.id}
						to="/assistant/$conversationId"
						params={{ conversationId: item.id }}
						aria-current={item.id === props.activeId ? "page" : undefined}
						className={clsx(
							"grid gap-0.5 rounded-md px-2.5 hover:bg-hover",
							props.compact ? "border-b border-border py-3" : "py-2",
							item.id === props.activeId && "bg-surface font-semibold hover:bg-surface",
						)}
					>
						<span className="truncate text-label font-medium text-text">
							{conversationTitle(t, item.title)}
						</span>
						<span className="flex items-center gap-1.5 text-micro text-text-muted">
							{status === null ? (
								when
							) : (
								<>
									<AssistantSprite className="w-4" mood={conversationMood(item.status)} />
									{richText("common.format.metadata", {
										rest: when,
										first: (
											<span className={clsx("font-medium", status.className)}>
												{t(status.label)}
											</span>
										),
									})}
								</>
							)}
						</span>
					</Link>
				);
			})}
			{conversations.hasNextPage ? (
				<LoadMoreButton
					onClick={conversations.fetchNextPage}
					isFetchingNextPage={conversations.isFetchingNextPage}
					label={t(kernelMessage("client.assistant.conversations.load-more"))}
				/>
			) : null}
		</nav>
	);
}
