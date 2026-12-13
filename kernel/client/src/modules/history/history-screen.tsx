import type { HistoryRow } from "@ryot-io/contract/modules/applications/history";
import { deviceTimeZone } from "@ryot-io/contract/schema/time-zone";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	paginationItems,
	useRyotInfiniteQuery,
	useRyotMutation,
} from "@ryot-io/plugin-client-sdk/react";
import {
	Badge,
	Button,
	buttonClassName,
	ChipRadioGroup,
	DestructiveConfirmation,
	Dialog,
	EmptyState,
	LoadMoreButton,
	RowGroup,
	SearchField,
	Skeleton,
	StatusMessage,
	Timeline,
	TimelineEntry,
	TimelineGroup,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { useNavigate } from "@tanstack/react-router";
import clsx from "clsx";
import { Effect } from "effect";
import { type ReactNode, useRef, useState } from "react";

import { activateLink } from "#/modules/navigation/link-activation";
import { useEdge } from "#/modules/shell/authenticated-shell-context";
import { HISTORY_HREF } from "#/modules/shell/destinations";
import { useSettledSearch } from "#/modules/trackers/records-items";
import { trackerEditFailure } from "#/modules/trackers/service";

import { PendingAnswers } from "./pending-answers";
import { PersonalFields } from "./personal-fields";
import { eraseNoteMutation } from "./personal-service";
import {
	formatHistoryDay,
	formatHistoryTime,
	formatHistoryWhen,
	historyDays,
	historyMarker,
} from "./presentation";
import {
	type HistoryInput,
	historyPageInput,
	historyPageQuery,
	type HistorySource,
	historySources,
	nextHistoryCursor,
} from "./service";

type SourceFilter = "all" | HistorySource;

export function HistoryScreen(props: { readonly entryKey: string | undefined }) {
	return props.entryKey === undefined ? (
		<HistoryBrowser />
	) : (
		<HistoryEvidence entryKey={props.entryKey} />
	);
}

function HistoryLoadFailed(props: { readonly retry: () => void }) {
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

function HistorySourceText(props: { readonly source: HistorySource }) {
	const t = useT();
	const text = t(kernelMessage("client.history.source.row", { source: props.source }));
	return props.source === "detached" ? (
		<Badge size="sm" variant="neutral">
			{text}
		</Badge>
	) : (
		<span>{text}</span>
	);
}

function useLatestRow(rows: readonly HistoryRow[], key: null | string) {
	const [known, setKnown] = useState<null | HistoryRow>(null);
	const fresh = key === null ? undefined : rows.find((row) => row.key === key);
	if (fresh !== undefined && fresh !== known) {
		setKnown(fresh);
	}
	return fresh ?? (known?.key === key ? known : null);
}

function useHistoryPages(input: HistoryInput) {
	const query = useRyotInfiniteQuery(historyPageQuery, input, {
		initialPageParam: undefined,
		getPageInput: historyPageInput,
		getNextPageParam: nextHistoryCursor,
	});
	const rows = paginationItems(
		query.pages,
		(page) => page.entries,
		(row) => row.key,
	);
	return { rows, query };
}

function HistorySkeleton() {
	const t = useT();
	return (
		<div
			role="status"
			className="grid gap-3"
			aria-label={t(kernelMessage("common.status.loading"))}
		>
			<Skeleton className="h-4 w-28 rounded-md" />
			<Skeleton className="h-12 rounded-lg" />
			<Skeleton className="h-12 rounded-lg" />
			<Skeleton className="h-12 rounded-lg" />
		</div>
	);
}

function HistoryMeta(props: { readonly row: HistoryRow }) {
	const t = useT();
	const formatters = useFormatters();
	const { row } = props;
	const time = formatHistoryTime(formatters, row);
	return (
		<>
			<span>{formatDisplayText(t, row.label)}</span>
			{time === null ? null : <span className="tabular-nums">{time}</span>}
			{row.source === "recorded" ? null : <HistorySourceText source={row.source} />}
		</>
	);
}

function HistorySummary(props: { readonly row: HistoryRow }) {
	const t = useT();
	const formatters = useFormatters();
	const { row } = props;
	return (
		<span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-label text-text-muted">
			<span>{formatDisplayText(t, row.label)}</span>
			<span>
				{formatHistoryWhen(formatters, row) ?? t(kernelMessage("client.history.date-unknown"))}
			</span>
			{row.source === "recorded" ? null : <HistorySourceText source={row.source} />}
		</span>
	);
}

function HistoryResults(props: {
	readonly empty: ReactNode;
	readonly rows: readonly HistoryRow[];
	readonly onOpen: (row: HistoryRow) => void;
	readonly query: ReturnType<typeof useHistoryPages>["query"];
}) {
	const { rows, query } = props;
	return (
		<>
			{query.isError ? <HistoryLoadFailed retry={query.retry} /> : null}
			{query.isPending ? <HistorySkeleton /> : null}
			{query.isSuccess && rows.length === 0 ? props.empty : null}
			{rows.length > 0 ? <HistoryTimeline rows={rows} onOpen={props.onOpen} /> : null}
			{query.hasNextPage ? (
				<LoadMoreButton onClick={query.loadMore} isFetchingNextPage={query.isFetchingNextPage} />
			) : null}
		</>
	);
}

function HistoryTimeline(props: {
	readonly rows: readonly HistoryRow[];
	readonly onOpen: (row: HistoryRow) => void;
}) {
	const t = useT();
	const edge = useEdge();
	const formatters = useFormatters();
	return (
		<Timeline>
			{historyDays(props.rows, deviceTimeZone()).map(({ day, rows }) => (
				<TimelineGroup
					compact={edge.compact}
					key={day ?? "unknown"}
					label={
						day === null
							? t(kernelMessage("client.history.date-unknown"))
							: formatHistoryDay(formatters, day)
					}
				>
					{rows.map((row) => (
						<TimelineEntry
							key={row.key}
							meta={<HistoryMeta row={row} />}
							marker={historyMarker(row.source)}
							title={
								<button
									type="button"
									onClick={() => props.onOpen(row)}
									className="text-left decoration-border-strong underline-offset-4 after:absolute after:inset-0 after:rounded-md hover:underline focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-focus"
								>
									{formatDisplayText(t, row.title)}
								</button>
							}
						/>
					))}
				</TimelineGroup>
			))}
		</Timeline>
	);
}

const eraseFailureMessage = (error: Error) => {
	const failure = trackerEditFailure(error);
	if (failure.kind === "rejected") {
		return failure.reason;
	}
	return kernelMessage(
		failure.kind === "changed" ? "client.personal.changed" : "client.history.erase-failed",
	);
};

function EraseNotes(props: {
	readonly entryKey: string;
	readonly revision: number;
	readonly onErased: () => void;
}) {
	const t = useT();
	const erase = useRyotMutation(eraseNoteMutation);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const [confirming, setConfirming] = useState(false);
	return (
		<>
			<Button
				ref={triggerRef}
				variant="dangerGhost"
				className="justify-self-start"
				onClick={() => setConfirming(true)}
			>
				<AppIcon name="trash-2" />
				{t(kernelMessage("client.history.erase"))}
			</Button>
			{confirming ? (
				<DestructiveConfirmation
					triggerRef={triggerRef}
					pending={erase.isPending}
					title={t(kernelMessage("client.history.erase-title"))}
					actionLabel={t(kernelMessage("client.history.erase"))}
					detail={t(kernelMessage("client.history.erase-detail"))}
					pendingLabel={t(kernelMessage("client.history.erasing"))}
					onClose={() => {
						erase.reset();
						setConfirming(false);
					}}
					errorMessage={erase.error === null ? undefined : t(eraseFailureMessage(erase.error))}
					onConfirm={() =>
						void Effect.runPromise(
							erase
								.mutateEffect({ key: props.entryKey, revision: props.revision })
								.pipe(Effect.match({ onSuccess: props.onErased, onFailure: () => undefined })),
						)
					}
				/>
			) : null}
		</>
	);
}

function HistoryDetail(props: { readonly row: HistoryRow; readonly onErased: () => void }) {
	const t = useT();
	const navigate = useNavigate();
	const { row } = props;
	const href = row.href;
	return (
		<div className="grid gap-6">
			{row.details.length === 0 ? null : (
				<RowGroup>
					<dl className="divide-y divide-border">
						{row.details.map((detail) => (
							<div
								key={JSON.stringify(detail)}
								className="flex min-h-11 items-baseline justify-between gap-4 px-4 py-2.5"
							>
								<dt className="shrink-0 text-label text-text-muted">
									{formatDisplayText(t, detail.label)}
								</dt>
								<dd className="min-w-0 text-right text-body break-words text-text">
									{detail.value}
								</dd>
							</div>
						))}
					</dl>
				</RowGroup>
			)}
			{href === null ? null : (
				<a
					href={href}
					onClick={activateLink(() => navigate({ href }))}
					className={clsx(buttonClassName("secondary", "md"), "justify-self-start")}
				>
					<AppIcon name="arrow-right" />
					{t(kernelMessage("client.history.open-original"))}
				</a>
			)}
			{row.event === null ? null : <PersonalFields notes={row.event} />}
			{row.item === null ? null : <PersonalFields notes={row.item} />}
			{row.source === "detached" && row.detachedRevision !== undefined ? (
				<EraseNotes entryKey={row.key} onErased={props.onErased} revision={row.detachedRevision} />
			) : null}
		</div>
	);
}

function HistoryEvidence(props: { readonly entryKey: string }) {
	const t = useT();
	const navigate = useNavigate();
	const { rows, query } = useHistoryPages({ key: props.entryKey });
	const only = rows.length === 1 ? rows[0] : undefined;
	const focused = useLatestRow(rows, only?.key ?? props.entryKey);
	const missing = query.isSuccess && rows.length === 0;
	const single = focused !== null && rows.length <= 1 && !missing;
	return (
		<div className="grid gap-5">
			<a
				href={HISTORY_HREF}
				onClick={activateLink(() => navigate({ href: HISTORY_HREF }))}
				className={clsx(buttonClassName("ghost", "sm"), "-ml-2 justify-self-start")}
			>
				<AppIcon name="chevron-left" />
				{t(kernelMessage("client.history.all"))}
			</a>
			{single ? (
				<article className="grid gap-5">
					{query.isError ? <HistoryLoadFailed retry={query.retry} /> : null}
					<header className="grid gap-1">
						<h2 className="text-heading font-semibold text-text">
							{formatDisplayText(t, focused.title)}
						</h2>
						<HistorySummary row={focused} />
					</header>
					<HistoryDetail row={focused} onErased={() => void navigate({ href: HISTORY_HREF })} />
				</article>
			) : (
				<HistoryResults
					rows={rows}
					query={query}
					onOpen={(row) => void navigate({ to: HISTORY_HREF, search: { key: row.key } })}
					empty={
						<EmptyState
							icon={<AppIcon size="lg" name="search-x" />}
							title={t(kernelMessage("client.history.missing"))}
						/>
					}
				/>
			)}
		</div>
	);
}

function HistoryBrowser() {
	const t = useT();
	const edge = useEdge();
	const [search, setSearch] = useState("");
	const [source, setSource] = useState<SourceFilter>("all");
	const [openKey, setOpenKey] = useState<null | string>(null);
	const settled = useSettledSearch(search);
	const { rows, query } = useHistoryPages({
		...(settled === "" ? {} : { search: settled }),
		...(source === "all" ? {} : { source }),
	});
	const open = useLatestRow(rows, openKey);
	const filtered = settled !== "" || source !== "all";
	return (
		<div className="grid gap-5">
			<PendingAnswers
				onFind={(title) => {
					setSearch(title);
					setSource("all");
				}}
			/>
			<div className="grid gap-3">
				<SearchField
					value={search}
					onChange={setSearch}
					label={t(kernelMessage("common.action.search"))}
					placeholder={t(kernelMessage("client.history.search"))}
				/>
				<ChipRadioGroup
					value={source}
					onChange={setSource}
					overflow={edge.compact ? "scroll" : "wrap"}
					label={t(kernelMessage("client.history.source"))}
					options={(["all", ...historySources] as const).map((value) => ({
						value,
						label: t(kernelMessage("client.history.source.filter", { source: value })),
					}))}
				/>
			</div>
			<HistoryResults
				rows={rows}
				query={query}
				onOpen={(row) => setOpenKey(row.key)}
				empty={
					<EmptyState
						icon={<AppIcon size="lg" name={filtered ? "search-x" : "history"} />}
						title={t(
							kernelMessage(filtered ? "client.history.no-matches" : "client.history.empty"),
						)}
					/>
				}
			/>
			{open === null ? null : (
				<Dialog
					onClose={() => setOpenKey(null)}
					title={formatDisplayText(t, open.title)}
					placement={edge.compact ? "sheet" : "side"}
					description={<HistorySummary row={open} />}
					closeLabel={t(kernelMessage("common.action.close"))}
				>
					<HistoryDetail row={open} onErased={() => setOpenKey(null)} />
				</Dialog>
			)}
		</div>
	);
}
