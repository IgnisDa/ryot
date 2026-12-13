import type { HistoryRow } from "@ryot-io/contract/modules/applications/history";
import type { TrackerLinks } from "@ryot-io/contract/modules/applications/trackers";
import { deviceTimeZone } from "@ryot-io/contract/schema/time-zone";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Field,
	IconButton,
	LoadMoreButton,
	RowGroup,
	SearchField,
	Skeleton,
	StatusMessage,
	TextField,
	Timeline,
	TimelineEntry,
	TimelineGroup,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import {
	formatHistoryDay,
	formatHistoryTime,
	formatHistoryWhen,
	historyDay,
	historyDays,
	historyMarker,
} from "#/modules/history/presentation";
import { historyEntriesQuery, useHistoryPages } from "#/modules/history/service";
import { activateLink } from "#/modules/navigation/link-activation";
import { useEdge } from "#/modules/shell/authenticated-shell-context";
import { HISTORY_HREF } from "#/modules/shell/destinations";

import { PhotoGallery } from "./photo-gallery";
import { rowButtonClassName, useSettledSearch } from "./records-items";

type Link = TrackerLinks["entries"][number];

const LINK_LIMIT = 32;

function LoadingRows() {
	const t = useT();
	return (
		<div
			role="status"
			className="grid gap-2"
			aria-label={t(kernelMessage("common.status.loading"))}
		>
			<Skeleton className="h-11 rounded-md" />
			<Skeleton className="h-11 rounded-md" />
		</div>
	);
}

function LoadFailed(props: { readonly retry: () => void }) {
	const t = useT();
	return (
		<StatusMessage
			tone="error"
			action={{ onClick: props.retry, label: t(kernelMessage("common.action.try-again")) }}
		>
			{t(kernelMessage("client.history.load-failed"))}
		</StatusMessage>
	);
}

const withinRange = (day: null | string, from: string, to: string) =>
	day !== null && (from === "" || day >= from) && (to === "" || day <= to);

export function LinksInput(props: {
	readonly disabled: boolean;
	readonly value: undefined | TrackerLinks;
	readonly onChange: (value: undefined | TrackerLinks) => void;
}) {
	const t = useT();
	const linked = props.value?.entries ?? [];
	const remove = (key: string) => {
		const entries = linked.filter((link) => link.key !== key);
		props.onChange(entries.length === 0 ? undefined : { entries, kind: "links" });
	};
	return (
		<div className="grid gap-4">
			{linked.length === 0 && props.disabled ? (
				<p className="text-label text-text-muted">{t(kernelMessage("client.links.none"))}</p>
			) : null}
			{linked.length === 0 ? null : (
				<RowGroup>
					<ul className="divide-y divide-border">
						{linked.map((link) => (
							<li key={link.key} className="flex min-h-11 items-center gap-3 px-4 py-1.5">
								<span className="min-w-0 flex-1 truncate text-body text-text">{link.title}</span>
								{props.disabled ? null : (
									<IconButton
										size="sm"
										onClick={() => remove(link.key)}
										label={t(kernelMessage("client.links.remove", { title: link.title }))}
									>
										<AppIcon name="x" />
									</IconButton>
								)}
							</li>
						))}
					</ul>
				</RowGroup>
			)}
			{props.disabled ? null : (
				<Candidates
					linked={linked}
					onAdd={(row) =>
						props.onChange({
							kind: "links",
							entries: [...linked, { key: row.key, title: row.title }],
						})
					}
				/>
			)}
		</div>
	);
}

function Candidates(props: {
	readonly linked: readonly Link[];
	readonly onAdd: (row: HistoryRow) => void;
}) {
	const t = useT();
	const formatters = useFormatters();
	const [search, setSearch] = useState("");
	const [from, setFrom] = useState("");
	const [to, setTo] = useState("");
	const settled = useSettledSearch(search);
	const { rows, query } = useHistoryPages(settled === "" ? {} : { search: settled });
	const ranged = from !== "" || to !== "";
	const full = props.linked.length >= LINK_LIMIT;
	const candidates = rows.filter(
		(row) =>
			!props.linked.some((link) => link.key === row.key) &&
			(!ranged || withinRange(historyDay(row, deviceTimeZone()), from, to)),
	);
	return (
		<div className="grid gap-3">
			<SearchField
				value={search}
				onChange={setSearch}
				label={t(kernelMessage("common.action.search"))}
				placeholder={t(kernelMessage("client.history.search"))}
			/>
			<div className="grid grid-cols-2 gap-3">
				{(
					[
						["client.links.from", from, setFrom],
						["client.links.to", to, setTo],
					] as const
				).map(([key, value, setValue]) => (
					<Field optional key={key} label={t(kernelMessage(key))}>
						{(control) => (
							<TextField
								{...control}
								type="date"
								value={value}
								onChange={(event) => setValue(event.currentTarget.value)}
							/>
						)}
					</Field>
				))}
			</div>
			{ranged ? (
				<h4 className="text-label font-semibold text-text-muted">
					{t(kernelMessage("client.links.suggested"))}
				</h4>
			) : null}
			{full ? (
				<p className="text-label text-text-muted">
					{t(kernelMessage("client.links.full", { count: LINK_LIMIT }))}
				</p>
			) : null}
			{query.isError ? <LoadFailed retry={query.retry} /> : null}
			{query.isPending ? <LoadingRows /> : null}
			{query.isSuccess && candidates.length === 0 ? (
				<p className="px-1 text-label text-text-muted">
					{t(
						kernelMessage(
							settled === "" && !ranged ? "client.history.empty" : "client.history.no-matches",
						),
					)}
				</p>
			) : null}
			{candidates.length === 0 ? null : (
				<RowGroup>
					<ul className="divide-y divide-border">
						{candidates.map((row) => (
							<li key={row.key}>
								<button
									type="button"
									disabled={full}
									className={rowButtonClassName}
									onClick={() => props.onAdd(row)}
								>
									<AppIcon name="plus" className="shrink-0 text-accent-text" />
									<span className="grid min-w-0 flex-1">
										<span className="truncate text-body text-text">
											{formatDisplayText(t, row.title)}
										</span>
										<span className="flex min-w-0 flex-wrap gap-x-3 text-label text-text-muted">
											<span>{formatDisplayText(t, row.label)}</span>
											<span>
												{formatHistoryWhen(formatters, row) ??
													t(kernelMessage("client.history.date-unknown"))}
											</span>
										</span>
									</span>
								</button>
							</li>
						))}
					</ul>
				</RowGroup>
			)}
			{query.hasNextPage ? (
				<LoadMoreButton onClick={query.loadMore} isFetchingNextPage={query.isFetchingNextPage} />
			) : null}
		</div>
	);
}

const historyHref = (key: string) => `${HISTORY_HREF}?${new URLSearchParams({ key })}`;

export function LinkedTimeline(props: { readonly entries: readonly Link[] }) {
	const t = useT();
	const edge = useEdge();
	const navigate = useNavigate();
	const formatters = useFormatters();
	const result = useRyotQuery(historyEntriesQuery, { keys: props.entries.map((link) => link.key) });
	if (result.data === undefined) {
		return result.isError ? <LoadFailed retry={result.refetch} /> : <LoadingRows />;
	}
	const timeZone = deviceTimeZone();
	const rows = [...result.data].sort(
		(left, right) =>
			compareCodeUnits(historyDay(left, timeZone) ?? "", historyDay(right, timeZone) ?? "") ||
			compareCodeUnits(left.occurredAt ?? "", right.occurredAt ?? ""),
	);
	const missing = props.entries.filter((link) => !rows.some((row) => row.key === link.key));
	const title = (key: string, text: string) => (
		<a
			href={historyHref(key)}
			onClick={activateLink(() => navigate({ search: { key }, to: HISTORY_HREF }))}
			className="decoration-border-strong underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
		>
			{text}
		</a>
	);
	return (
		<Timeline>
			{historyDays(rows, timeZone).map(({ day, rows: dayRows }) => (
				<TimelineGroup
					compact={edge.compact}
					key={day ?? "unknown"}
					label={
						day === null
							? t(kernelMessage("client.history.date-unknown"))
							: formatHistoryDay(formatters, day)
					}
				>
					{dayRows.map((row) => {
						const time = formatHistoryTime(formatters, row);
						return (
							<TimelineEntry
								key={row.key}
								marker={historyMarker(row.source)}
								title={title(row.key, formatDisplayText(t, row.title))}
								meta={
									<>
										<span>{formatDisplayText(t, row.label)}</span>
										{time === null ? null : <span className="tabular-nums">{time}</span>}
									</>
								}
							>
								{row.photoIds === undefined || row.photoIds.length === 0 ? null : (
									<PhotoGallery ids={row.photoIds} />
								)}
							</TimelineEntry>
						);
					})}
				</TimelineGroup>
			))}
			{missing.length === 0 ? null : (
				<TimelineGroup compact={edge.compact} label={t(kernelMessage("client.links.unavailable"))}>
					{missing.map((link) => (
						<TimelineEntry key={link.key} title={link.title} marker={{ tone: "muted" }} />
					))}
				</TimelineGroup>
			)}
		</Timeline>
	);
}
