import {
	type Formatters,
	paginationItems,
	useBackgroundSubmission,
	useFormatters,
	useRyotInfiniteQuery,
} from "@ryot-io/plugin-client-sdk/react";
import { nextPageCursor } from "@ryot-io/plugin-kit/ryotql";
import type { TimeZone } from "@ryot-io/plugin-kit/schema";
import {
	Button,
	DestructiveConfirmation,
	LoadMoreButton,
	MenuButton,
	RowGroup,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { formatDate } from "@ryot-io/plugin-ui-sdk/datetime";
import { DataTable } from "@ryot-io/plugin-ui-sdk/table";
import { Fragment, type RefObject, useMemo, useRef, useState } from "react";

import { sectionHeadingClass } from "../exercise/styles";
import { type FitnessText, useFitnessMessages } from "../messages";
import { formatNumber } from "../workout/format";
import {
	formatValue,
	groupByMonth,
	groupReadings,
	type MonthSection,
	type ReadingGroup,
	type ReadingValue,
} from "./model";
import {
	deleteReadingsSubmission,
	readingFailureMessage,
	updateReadingsSubmission,
} from "./mutations";
import { readingsQuery } from "./queries";
import { MeasurementDialog } from "./reading-composer";

type LogMetric = { readonly id: string; readonly name: string; readonly unit: null | string };

export function ReadingLog(props: {
	readonly compact: boolean;
	readonly timeZone: TimeZone;
	readonly columns: readonly LogMetric[];
	readonly metrics: readonly LogMetric[];
}) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const { columns, metrics, timeZone } = props;
	const result = useRyotInfiniteQuery(
		readingsQuery,
		{},
		{
			initialPageParam: undefined,
			getNextPageParam: nextPageCursor,
			getPageInput: (input, after: string | undefined) => ({ ...input, after }),
		},
	);
	const readings = useMemo(
		() =>
			paginationItems(
				result.pages,
				(page) => page.items,
				({ id }) => id,
			),
		[result.pages],
	);
	const groups = useMemo(() => groupReadings(readings), [readings]);
	const sections = useMemo(
		() => groupByMonth(formatters, groups, timeZone, result.hasNextPage),
		[formatters, groups, result.hasNextPage, timeZone],
	);
	return (
		<section
			className="flex min-w-0 flex-col gap-2.5"
			aria-label={text("client.measurements.log-heading")}
		>
			<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
				<h2 className={sectionHeadingClass}>{text("client.measurements.log-heading")}</h2>
				{result.pages.length === 0 ? null : (
					<span className="text-label text-text-muted tabular-nums">
						{text(
							result.hasNextPage
								? "client.measurements.log-count-more"
								: "client.measurements.log-count",
							{ count: groups.length },
						)}
					</span>
				)}
			</div>
			{result.pages.length === 0 ? (
				<LogPlaceholder onRetry={result.retry} failed={result.isError} />
			) : (
				<>
					{props.compact ? (
						<ReadingLogList metrics={metrics} sections={sections} timeZone={timeZone} />
					) : (
						<ReadingLogTable
							columns={columns}
							metrics={metrics}
							sections={sections}
							timeZone={timeZone}
						/>
					)}
					{result.isError ? (
						<div className="flex flex-col items-start gap-3">
							<StatusMessage tone="error">
								{text("client.measurements.log-more-failed")}
							</StatusMessage>
							<Button variant="secondary" onClick={result.retry} disabled={result.isFetching}>
								{text("common.action.try-again")}
							</Button>
						</div>
					) : null}
					{result.hasNextPage && !result.isError ? (
						<LoadMoreButton
							variant="secondary"
							className="self-center"
							disabled={result.isFetching}
							onClick={result.fetchNextPage}
							isFetchingNextPage={result.isFetchingNextPage}
							label={text("client.measurements.log-show-more")}
						/>
					) : null}
				</>
			)}
		</section>
	);
}

const sectionCount = (text: FitnessText, section: MonthSection) =>
	text(section.partial ? "client.measurements.log-count-more" : "client.measurements.log-count", {
		count: section.groups.length,
	});

function LogPlaceholder(props: { readonly failed: boolean; readonly onRetry: () => void }) {
	const text = useFitnessMessages();
	if (!props.failed) {
		return <StatusMessage tone="pending">{text("client.measurements.log-loading")}</StatusMessage>;
	}
	return (
		<div className="flex flex-col items-start gap-3">
			<StatusMessage tone="error">{text("client.measurements.log-failed")}</StatusMessage>
			<Button variant="secondary" onClick={props.onRetry}>
				{text("common.action.try-again")}
			</Button>
		</div>
	);
}

function ValueCell(props: { readonly reading: undefined | ReadingValue }) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const { reading } = props;
	if (reading === undefined) {
		return <td className="px-3 py-2.5 text-right text-text-muted">—</td>;
	}
	const change = readingChange(text, formatters, reading);
	return (
		<td className="px-3 py-2.5 text-right">
			{formatNumber(formatters, reading.value)}
			{change === undefined ? null : (
				<span className="block text-micro text-text-muted">{change}</span>
			)}
		</td>
	);
}

const readingChange = (text: FitnessText, formatters: Formatters, reading: ReadingValue) => {
	if (reading.previous === null) {
		return undefined;
	}
	const difference = reading.value - reading.previous;
	const amount = formatNumber(formatters, Math.abs(difference));
	return amount === "0"
		? text("client.measurements.no-change")
		: text("client.measurements.change", { amount, direction: difference > 0 ? "up" : "down" });
};

function DeleteMeasurementConfirmation(props: {
	readonly takenAt: string;
	readonly group: ReadingGroup;
	readonly onClose: () => void;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const text = useFitnessMessages();
	const { group, onClose, takenAt } = props;
	const remove = useBackgroundSubmission(deleteReadingsSubmission);
	return (
		<DestructiveConfirmation
			onClose={onClose}
			pending={remove.isSending}
			triggerRef={props.triggerRef}
			pendingLabel={text("common.status.deleting")}
			title={text("client.measurements.delete-title")}
			actionLabel={text("client.measurements.delete-action")}
			errorMessage={readingFailureMessage(text, remove.error, "delete")}
			detail={text("client.measurements.delete-detail", { takenAt, count: group.values.size })}
			onConfirm={() => remove.submit({ remove: { entryId: group.id } }, { onAccepted: onClose })}
		/>
	);
}

function EditMeasurementDialog(props: {
	readonly group: ReadingGroup;
	readonly onClose: () => void;
	readonly metrics: readonly LogMetric[];
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const text = useFitnessMessages();
	const { group, metrics, onClose } = props;
	const update = useBackgroundSubmission(updateReadingsSubmission);
	const [initial] = useState(() => ({
		comment: group.comment,
		occurredAt: group.occurredAt,
		values: metrics.flatMap(({ id }) => {
			const reading = group.values.get(id);
			return reading === undefined ? [] : [{ metricId: id, value: reading.value }];
		}),
	}));
	return (
		<MeasurementDialog
			initial={initial}
			metrics={metrics}
			onClose={onClose}
			pending={update.isSending}
			triggerRef={props.triggerRef}
			submitLabel={text("common.action.save")}
			pendingLabel={text("common.status.saving")}
			label={text("client.measurements.edit-title")}
			closeLabel={text("client.measurements.edit-close")}
			errorMessage={readingFailureMessage(text, update.error, "edit")}
			onSubmit={(readings) =>
				update.submit({ update: { ...readings, entryId: group.id } }, { onAccepted: onClose })
			}
		/>
	);
}

const formatTakenAt = (
	text: FitnessText,
	formatters: Formatters,
	occurredAt: string,
	timeZone: TimeZone,
) =>
	text("client.measurements.taken-at", {
		time: formatDate(formatters, "time", occurredAt, timeZone),
		day: formatDate(formatters, "dayMonth", occurredAt, timeZone),
	});

function ReadingActions(props: {
	readonly menu?: true;
	readonly timeZone: TimeZone;
	readonly group: ReadingGroup;
	readonly metrics: readonly LogMetric[];
}) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const { group, metrics, timeZone } = props;
	const editTrigger = useRef<HTMLButtonElement>(null);
	const deleteTrigger = useRef<HTMLButtonElement>(null);
	const [editing, setEditing] = useState(false);
	const [confirming, setConfirming] = useState(false);
	const takenAt = formatTakenAt(text, formatters, group.occurredAt, timeZone);
	return (
		<>
			{props.menu ? (
				<MenuButton
					label={text("client.measurements.options-from", { takenAt })}
					triggerRef={(node) => {
						editTrigger.current = node;
						deleteTrigger.current = node;
					}}
					items={[
						{
							key: "edit",
							icon: "pencil",
							onSelect: () => setEditing(true),
							label: text("common.action.edit"),
						},
						{
							key: "delete",
							icon: "trash-2",
							destructive: true,
							onSelect: () => setConfirming(true),
							label: text("common.action.delete"),
						},
					]}
				/>
			) : (
				<>
					<Button
						size="sm"
						className="mr-1"
						variant="outline"
						ref={editTrigger}
						onClick={() => setEditing(true)}
						aria-label={text("client.measurements.edit-from", { takenAt })}
					>
						{text("common.action.edit")}
					</Button>
					<Button
						size="sm"
						variant="outline"
						ref={deleteTrigger}
						onClick={() => setConfirming(true)}
						aria-label={text("client.measurements.delete-from", { takenAt })}
					>
						{text("common.action.delete")}
					</Button>
				</>
			)}
			{confirming ? (
				<DeleteMeasurementConfirmation
					group={group}
					takenAt={takenAt}
					triggerRef={deleteTrigger}
					onClose={() => setConfirming(false)}
				/>
			) : null}
			{editing ? (
				<EditMeasurementDialog
					group={group}
					metrics={metrics}
					triggerRef={editTrigger}
					onClose={() => setEditing(false)}
				/>
			) : null}
		</>
	);
}

/** Readings as rows of text, for a screen too narrow for a column per metric. */
function ReadingLogList(props: {
	readonly timeZone: TimeZone;
	readonly metrics: readonly LogMetric[];
	readonly sections: readonly MonthSection[];
}) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const { metrics, sections, timeZone } = props;
	return (
		<div className="grid min-w-0 gap-5">
			{sections.map((section) => (
				<section key={section.label} className="grid min-w-0 gap-2">
					<h3 className="flex items-baseline gap-2 text-body font-semibold text-text">
						{section.label}
						<span className="text-label font-normal text-text-muted">
							{sectionCount(text, section)}
						</span>
					</h3>
					<RowGroup>
						<ul className="divide-y divide-border">
							{section.groups.map((group) => (
								<li key={group.id} className="flex min-w-0 items-start gap-2 py-2.5 pr-1.5 pl-4">
									<div className="grid min-w-0 flex-1 gap-1">
										<p className="text-label text-text-muted">
											{formatTakenAt(text, formatters, group.occurredAt, timeZone)}
										</p>
										<dl className="grid gap-0.5">
											{metrics.map(({ id, name, unit }) => {
												const reading = group.values.get(id);
												if (reading === undefined) {
													return null;
												}
												const change = readingChange(text, formatters, reading);
												return (
													<div key={id} className="flex min-w-0 items-baseline gap-2 text-body">
														<dt className="min-w-0 truncate text-text-muted">{name}</dt>
														<dd className="shrink-0 font-semibold tabular-nums">
															{formatValue(formatters, text, reading.value, unit)}
														</dd>
														{change === undefined ? null : (
															<dd className="shrink-0 text-label text-text-muted tabular-nums">
																{change}
															</dd>
														)}
													</div>
												);
											})}
										</dl>
										{group.comment ? (
											<p className="line-clamp-2 text-label wrap-anywhere text-text-muted">
												{group.comment}
											</p>
										) : null}
									</div>
									<ReadingActions menu group={group} metrics={metrics} timeZone={timeZone} />
								</li>
							))}
						</ul>
					</RowGroup>
				</section>
			))}
		</div>
	);
}

function ReadingLogTable(props: {
	readonly timeZone: TimeZone;
	readonly columns: readonly LogMetric[];
	readonly metrics: readonly LogMetric[];
	readonly sections: readonly MonthSection[];
}) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const { columns, metrics, sections, timeZone } = props;
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
	const columnIds = new Set(columns.map(({ id }) => id));
	const span = columns.length + 4;
	const toggle = (occurredAt: string) =>
		setExpanded((current) => {
			const next = new Set(current);
			if (!next.delete(occurredAt)) {
				next.add(occurredAt);
			}
			return next;
		});
	return (
		<DataTable
			minWidth="md"
			data={sections}
			getRowId={(section) => section.label}
			columns={[
				{ id: "date", header: text("client.workouts.column-date") },
				...columns.map(({ id, name, unit }) => ({
					id,
					align: "end" as const,
					header:
						unit === null || unit === ""
							? name
							: text("client.measurements.name-with-unit", { name, unit }),
				})),
				{ id: "other", header: text("client.measurements.column-other") },
				{ id: "note", header: text("property.note") },
				{
					id: "actions",
					header: <span className="sr-only">{text("client.measurements.column-actions")}</span>,
				},
			]}
			renderRow={(section) => (
				<>
					<tr className="border-t border-border">
						<th
							colSpan={span}
							scope="colgroup"
							className="bg-bg px-3 py-2 text-left text-body font-semibold text-text"
						>
							{section.label}
							<span className="ml-2 text-label font-normal text-text-muted">
								{sectionCount(text, section)}
							</span>
						</th>
					</tr>
					{section.groups.map((group) => {
						const others = metrics.filter(({ id }) => !columnIds.has(id) && group.values.has(id));
						const open = expanded.has(group.id);
						return (
							<Fragment key={group.id}>
								<tr className="border-t border-border">
									<td className="px-3 py-2.5 whitespace-nowrap">
										{formatTakenAt(text, formatters, group.occurredAt, timeZone)}
									</td>
									{columns.map(({ id }) => (
										<ValueCell key={id} reading={group.values.get(id)} />
									))}
									<td className="px-3 py-2.5">
										{others.length === 0 ? (
											<span className="text-text-muted">—</span>
										) : (
											<Button
												size="sm"
												variant="ghost"
												aria-expanded={open}
												onClick={() => toggle(group.id)}
											>
												{open
													? text("client.measurements.hide")
													: text("client.format.more-count", { count: others.length })}
											</Button>
										)}
									</td>
									<td className="px-3 py-2.5">
										<p className="line-clamp-2 max-w-xs min-w-32 wrap-anywhere">{group.comment}</p>
									</td>
									<td className="px-3 py-2.5 text-right whitespace-nowrap">
										<ReadingActions group={group} metrics={metrics} timeZone={timeZone} />
									</td>
								</tr>
								{open ? (
									<tr>
										<td />
										<td colSpan={span - 1} className="px-3 pb-2.5">
											<dl className="flex flex-wrap gap-x-4 gap-y-1">
												{others.map(({ id, name, unit }) => (
													<div key={id} className="flex gap-1.5">
														<dt className="text-text-muted">{name}</dt>
														<dd>
															{formatValue(
																formatters,
																text,
																group.values.get(id)?.value ?? 0,
																unit,
															)}
														</dd>
													</div>
												))}
											</dl>
										</td>
									</tr>
								) : null}
							</Fragment>
						);
					})}
				</>
			)}
		/>
	);
}
