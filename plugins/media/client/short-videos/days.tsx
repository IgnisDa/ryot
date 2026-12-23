import {
	paginationItems,
	useBackgroundSubmission,
	useFormatters,
	useRyotInfiniteQuery,
} from "@ryot-io/plugin-client-sdk/react";
import { nextPageCursor } from "@ryot-io/plugin-kit/ryotql";
import {
	DestructiveConfirmation,
	IconButton,
	LoadMoreButton,
	StatusMessage,
	useMetricFormat,
} from "@ryot-io/plugin-ui-sdk";
import { formatCalendarDate } from "@ryot-io/plugin-ui-sdk/datetime";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { DataTable, type DataTableColumn } from "@ryot-io/plugin-ui-sdk/table";
import { type RefObject, useMemo, useRef, useState } from "react";

import type { ShortVideoDay } from "../../shared/short-video-recipes";
import { type MediaText, useMediaMessages } from "../messages";
import { ShortVideosDialog } from "./dialog";
import { setShortVideosSubmission, shortVideoDaysQuery } from "./queries";
import { useShortVideoUnit } from "./trend";

const rowId = ({ app, date }: ShortVideoDay) => JSON.stringify([date, app]);

const columns = (
	text: MediaText,
	formatters: ReturnType<typeof useFormatters>,
	props: { readonly today: string; readonly apps: readonly string[] },
): readonly DataTableColumn<ShortVideoDay>[] => [
	{
		id: "date",
		rowHeader: true,
		header: text("property.date"),
		cellClassName: "whitespace-nowrap",
		cell: ({ date }) => formatCalendarDate(formatters, "date", date),
	},
	{ id: "app", cell: ({ app }) => app, header: text("property.app") },
	{
		id: "count",
		align: "end",
		header: text("property.short-video-count"),
		cell: ({ count }) => formatters.number().format(count),
	},
	{
		align: "end",
		header: null,
		id: "actions",
		report: false,
		cellClassName: "whitespace-nowrap",
		cell: (day) => <DayActions {...props} day={day} />,
	},
];

/** The count of each app on each day, from the newest, to correct or delete. */
export function ShortVideoDays(props: {
	readonly today: string;
	readonly apps: readonly string[];
}) {
	const text = useMediaMessages();
	const formatters = useFormatters();
	const days = useRyotInfiniteQuery(
		shortVideoDaysQuery,
		{},
		{
			initialPageParam: undefined,
			getNextPageParam: nextPageCursor,
			getPageInput: (_input, after: string | undefined) => ({ after }),
		},
	);
	const rows = useMemo(
		() => paginationItems(days.pages, (page) => page.items, rowId),
		[days.pages],
	);
	const retry = { onClick: days.retry, label: text("common.action.try-again") };
	let status = null;
	if (days.isError) {
		status = (
			<StatusMessage tone="error" action={retry}>
				{text("short-videos.load-more-failed")}
			</StatusMessage>
		);
	} else if (days.pages.length === 0) {
		status = <StatusMessage tone="pending">{text("common.status.loading")}</StatusMessage>;
	}
	return (
		<section aria-label={text("short-videos.days")} className="flex min-w-0 flex-col gap-2.5">
			<h2 className="text-body font-semibold text-text">{text("short-videos.days")}</h2>
			{rows.length === 0 ? null : (
				<DataTable
					data={rows}
					getRowId={rowId}
					aria-label={text("short-videos.days")}
					columns={columns(text, formatters, props)}
				/>
			)}
			{status}
			{days.hasNextPage && !days.isError ? (
				<LoadMoreButton
					className="self-center"
					disabled={days.isFetching}
					onClick={days.fetchNextPage}
					isFetchingNextPage={days.isFetchingNextPage}
				/>
			) : null}
		</section>
	);
}

function DeleteDay(props: {
	readonly date: string;
	readonly day: ShortVideoDay;
	readonly onClose: () => void;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const { day, date, onClose } = props;
	const text = useMediaMessages();
	const unit = useShortVideoUnit();
	const format = useMetricFormat();
	const remove = useBackgroundSubmission(setShortVideosSubmission);
	return (
		<DestructiveConfirmation
			onClose={onClose}
			pending={remove.isSending}
			triggerRef={props.triggerRef}
			title={text("short-videos.delete-title")}
			pendingLabel={text("common.status.deleting")}
			actionLabel={text("short-videos.delete-action")}
			errorMessage={remove.error === null ? undefined : text("short-videos.delete-failed")}
			onConfirm={() =>
				remove.submit({ day: { count: 0, app: day.app, date: day.date } }, { onAccepted: onClose })
			}
			detail={text("short-videos.delete-detail", {
				date,
				app: day.app,
				amount: format.formatMetric(day.count, unit),
			})}
		/>
	);
}

function DayActions(props: {
	readonly today: string;
	readonly day: ShortVideoDay;
	readonly apps: readonly string[];
}) {
	const { day } = props;
	const text = useMediaMessages();
	const formatters = useFormatters();
	const editTrigger = useRef<HTMLButtonElement>(null);
	const deleteTrigger = useRef<HTMLButtonElement>(null);
	const [open, setOpen] = useState<"edit" | "delete">();
	const named = { app: day.app, date: formatCalendarDate(formatters, "date", day.date) };
	const close = () => setOpen(undefined);
	return (
		<>
			<IconButton
				ref={editTrigger}
				onClick={() => setOpen("edit")}
				label={text("short-videos.edit", named)}
			>
				<AppIcon name="pencil" />
			</IconButton>
			<IconButton
				ref={deleteTrigger}
				onClick={() => setOpen("delete")}
				label={text("short-videos.delete", named)}
			>
				<AppIcon name="trash-2" />
			</IconButton>
			{open === "edit" ? (
				<ShortVideosDialog {...props} onClose={close} triggerRef={editTrigger} />
			) : null}
			{open === "delete" ? (
				<DeleteDay day={day} onClose={close} date={named.date} triggerRef={deleteTrigger} />
			) : null}
		</>
	);
}
