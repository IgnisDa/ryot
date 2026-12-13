import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	paginationItems,
	useRyotInfiniteQuery,
	useRyotMutation,
	useRyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Dialog,
	EmptyState,
	IconButton,
	LoadMoreButton,
	Notice,
	RowGroup,
	SearchField,
	SegmentedControl,
	Skeleton,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Effect } from "effect";
import { useEffect, useEffectEvent, useState } from "react";

import { arrangementQuery } from "#/modules/applications/service";
import { useEdge } from "#/modules/shell/authenticated-shell-context";
import { formatDateTime } from "#/modules/ui/date-time";

import { answerSummary } from "./records-answers";
import { AnswerList, EntryForm } from "./records-entry";
import { ItemNameDialog, MergeDialog, rowButtonClassName, useSettledSearch } from "./records-items";
import { entryPresets } from "./records-presets";
import {
	keepTrackerDraftMutation,
	pageInput,
	trackerDraftsQuery,
	type TrackerPageData,
	type TrackerPageInput,
	trackerPageParam,
	trackerPageQuery,
	type TrackerRecordEntry,
	type TrackerRecordItem,
} from "./records-service";
import type { TrackerDraft } from "./records-storage";
import { trackerEditFailure } from "./service";
import { EntrySharing } from "./sharing";

export type TrackerFocus =
	{ readonly kind: "log" } | { readonly id: string; readonly kind: "item" | "entry" };
type View = "items" | "history";
type Overlay =
	| { readonly kind: "name"; readonly item?: TrackerRecordItem }
	| { readonly kind: "merge"; readonly item: TrackerRecordItem }
	| { readonly kind: "share"; readonly entry: TrackerRecordEntry }
	| {
			readonly kind: "entry";
			readonly draft?: TrackerDraft;
			readonly item?: TrackerRecordItem;
			readonly entry?: TrackerRecordEntry;
	  };

const nextOffset = (view: View) => (page: TrackerPageData) =>
	(view === "items" ? page.nextItems : page.nextEntries) ?? null;

export function TrackerRecords(props: {
	readonly trackerId: string;
	readonly focus?: undefined | TrackerFocus;
	readonly onFocused?: undefined | (() => void);
}) {
	const t = useT();
	const edge = useEdge();
	const placement = edge.compact ? "sheet" : "center";
	const [view, setView] = useState<View>("items");
	const [search, setSearch] = useState("");
	const [missing, setMissing] = useState(false);
	const [history, setHistory] = useState<null | TrackerRecordItem>(null);
	const [overlay, setOverlay] = useState<null | Overlay>(null);
	const drafts = useRyotQuery(trackerDraftsQuery, props.trackerId, { refreshOnMutation: false });
	const arrangement = useRyotQuery(arrangementQuery);
	const keepDraft = useRyotMutation(keepTrackerDraftMutation);
	const settled = useSettledSearch(search);
	const query = useRecordPages(
		{ trackerId: props.trackerId, ...(settled === "" ? {} : { search: settled }) },
		view,
	);
	const loaded = query.pages.at(0)?.definition;
	const [known, setKnown] = useState<undefined | TrackerDefinition>(undefined);
	if (loaded !== undefined && loaded !== known) {
		setKnown(loaded);
	}
	const definition = loaded ?? known;
	const items = paginationItems(
		query.pages,
		(page) => page.items,
		(item) => item.id,
	);
	const entries = paginationItems(
		query.pages,
		(page) => page.entries,
		(entry) => entry.id,
	);
	const close = () => {
		setOverlay(null);
		drafts.refetch();
	};
	const reload = () => {
		close();
		query.refetch();
	};
	const open = (next: Overlay) => {
		const entryId = next.kind === "entry" ? next.entry?.id : undefined;
		const draft = drafts.data?.find((stored) => stored.entryId === entryId);
		setOverlay(next.kind === "entry" && draft !== undefined ? { ...next, draft } : next);
	};
	const focus = props.focus;
	let focusKey: null | string = null;
	if (focus !== undefined) {
		focusKey = focus.kind === "log" ? focus.kind : `${focus.kind}:${focus.id}`;
	}
	const [handled, setHandled] = useState<null | string>(null);
	if (handled !== null && focusKey === null) {
		setHandled(null);
	}
	if (focusKey === "log" && handled !== focusKey && definition !== undefined) {
		setHandled(focusKey);
		if (!definition.retired) {
			setOverlay({ kind: "entry" });
		}
	}
	const notifyFocused = useEffectEvent((current: null | string) => {
		if (current !== null) {
			props.onFocused?.();
		}
	});
	useEffect(() => notifyFocused(handled), [handled]);
	const focused = (found: null | Overlay | TrackerRecordItem) => {
		setHandled(focusKey);
		setMissing(found === null);
		if (found === null) {
			return;
		}
		if ("kind" in found) {
			open(found);
		} else {
			setHistory(found);
		}
	};
	const focusPage = (page: TrackerPageData) => {
		if (focus === undefined || focus.kind === "log") {
			return;
		}
		const entry = page.entries.find(({ id }) => focus.kind === "entry" && id === focus.id);
		const item = page.items.find(({ id }) =>
			focus.kind === "item" ? id === focus.id : id === entry?.itemId,
		);
		if (entry !== undefined && !page.definition.retired) {
			focused({ entry, kind: "entry" });
			return;
		}
		focused(item ?? null);
	};
	const discard = (draft: TrackerDraft) =>
		void Effect.runPromise(
			keepDraft
				.mutateEffect({ draft: null, entryId: draft.entryId })
				.pipe(Effect.ensuring(Effect.sync(drafts.refetch))),
		);
	if (definition === undefined) {
		if (query.isError) {
			const unavailable = trackerEditFailure(query.error).kind === "unavailable";
			return unavailable ? (
				<EmptyState
					icon={<AppIcon size="lg" name="search-x" />}
					title={t(kernelMessage("client.records.unavailable"))}
				/>
			) : (
				<StatusMessage
					tone="error"
					action={{ onClick: query.retry, label: t(kernelMessage("common.action.try-again")) }}
				>
					{t(kernelMessage("client.records.load-failed"))}
				</StatusMessage>
			);
		}
		return <RecordsSkeleton />;
	}
	const writable = !definition.retired;
	const rows = view === "items" ? items.length : entries.length;
	return (
		<div className="grid gap-4">
			{focus === undefined || focus.kind === "log" || handled === focusKey ? null : (
				<FocusRecord
					onPage={focusPage}
					onMissing={() => focused(null)}
					input={
						focus.kind === "item"
							? { itemId: focus.id, trackerId: props.trackerId }
							: { focusEntry: focus.id, trackerId: props.trackerId }
					}
				/>
			)}
			{missing ? (
				<Notice tone="warning" icon={<AppIcon name="search-x" />}>
					{t(kernelMessage("client.records.write.unavailable"))}
				</Notice>
			) : null}
			{writable ? null : (
				<Notice tone="info" icon={<AppIcon name="archive" />}>
					{t(kernelMessage("client.records.retired"))}
				</Notice>
			)}
			{writable
				? (drafts.data ?? []).map((draft) => (
						<DraftNotice
							draft={draft}
							key={draft.entryId}
							onDiscard={() => discard(draft)}
							onResume={() => setOverlay({ draft, kind: "entry" })}
						/>
					))
				: null}
			<div className="flex items-center gap-2">
				<SearchField
					value={search}
					className="flex-1"
					onChange={setSearch}
					label={t(kernelMessage("common.action.search"))}
					placeholder={t(kernelMessage("client.records.search.placeholder"))}
				/>
				{writable ? (
					<Button onClick={() => setOverlay({ kind: "entry" })}>
						<AppIcon name="plus" />
						{t(kernelMessage("client.records.entry.log"))}
					</Button>
				) : null}
			</div>
			<div className="flex items-center justify-between gap-3">
				<SegmentedControl
					value={view}
					onChange={setView}
					label={t(kernelMessage("client.records.view"))}
					options={[
						{
							value: "items",
							label: t(kernelMessage("client.records.view.items")),
							content: t(kernelMessage("client.records.view.items")),
						},
						{
							value: "history",
							label: t(kernelMessage("client.records.view.history")),
							content: t(kernelMessage("client.records.view.history")),
						},
					]}
				/>
				{view === "items" && writable ? (
					<Button
						size="sm"
						variant="ghost"
						onClick={() => setOverlay({ kind: "name" })}
						aria-label={t(
							kernelMessage("client.records.item.add-label", { name: definition.itemName }),
						)}
					>
						<AppIcon name="plus" />
						{t(kernelMessage("common.action.add"))}
					</Button>
				) : null}
			</div>
			{query.isError ? (
				<StatusMessage
					tone="error"
					action={{ onClick: query.retry, label: t(kernelMessage("common.action.try-again")) }}
				>
					{t(kernelMessage("client.records.load-failed"))}
				</StatusMessage>
			) : null}
			{rows === 0 && !query.isPending && !query.isError ? (
				<EmptyState
					icon={<AppIcon size="lg" name={settled === "" ? "clipboard-list" : "search-x"} />}
					title={t(
						kernelMessage(
							settled === "" ? "client.records.empty.title" : "client.records.no-matches",
						),
					)}
				/>
			) : null}
			{query.isPending ? <RecordsSkeleton rows /> : null}
			{view === "items" && items.length > 0 ? (
				<RowGroup>
					<ul className="divide-y divide-border">
						{items.map((item) => (
							<li key={item.id}>
								<button
									type="button"
									className={rowButtonClassName}
									onClick={() => setHistory(item)}
								>
									<span className="min-w-0 flex-1 truncate text-body font-medium text-text">
										{item.name}
									</span>
									<AppIcon name="chevron-right" className="shrink-0 text-text-subtle" />
								</button>
							</li>
						))}
					</ul>
				</RowGroup>
			) : null}
			{view === "history" && entries.length > 0 ? (
				<EntryList
					showItem
					entries={entries}
					definition={definition}
					onShare={(entry) => setOverlay({ entry, kind: "share" })}
					onOpen={writable ? (entry) => open({ entry, kind: "entry" }) : undefined}
				/>
			) : null}
			{query.hasNextPage ? (
				<LoadMoreButton onClick={query.loadMore} isFetchingNextPage={query.isFetchingNextPage} />
			) : null}
			{history === null ? null : (
				<ItemHistory
					onOpen={open}
					item={history}
					writable={writable}
					definition={definition}
					onClose={() => setHistory(null)}
					placement={edge.compact ? "sheet" : "side"}
				/>
			)}
			{overlay?.kind === "entry" ? (
				<EntryForm
					onClose={close}
					onSaved={close}
					onReload={reload}
					item={overlay.item}
					draft={overlay.draft}
					entry={overlay.entry}
					placement={placement}
					definition={definition}
					presets={entryPresets(arrangement.data?.forms, props.trackerId)}
				/>
			) : null}
			{overlay?.kind === "share" ? (
				<EntrySharing
					onClose={close}
					entry={overlay.entry}
					placement={placement}
					definition={definition}
				/>
			) : null}
			{overlay?.kind === "name" ? (
				<ItemNameDialog
					onClose={close}
					onReload={reload}
					item={overlay.item}
					placement={placement}
					definition={definition}
					onSaved={(item) => {
						close();
						if (history !== null && history.id === item.id) {
							setHistory(item);
						}
					}}
				/>
			) : null}
			{overlay?.kind === "merge" ? (
				<MergeDialog
					onClose={close}
					onReload={reload}
					item={overlay.item}
					placement={placement}
					definition={definition}
					onMerged={() => {
						close();
						setHistory(null);
					}}
				/>
			) : null}
		</div>
	);
}

function useRecordPages(input: TrackerPageInput, view: View) {
	return useRyotInfiniteQuery(
		trackerPageQuery,
		{ view, input },
		{
			initialPageParam: trackerPageParam,
			getNextPageParam: nextOffset(view),
			getPageInput: (key, offset: number | undefined) => pageInput(key.input, offset),
		},
	);
}

function RecordsSkeleton(props: { readonly rows?: boolean }) {
	const t = useT();
	return (
		<div
			role="status"
			className="grid gap-3"
			aria-label={t(kernelMessage("common.status.loading"))}
		>
			{props.rows ? null : <Skeleton className="h-11 rounded-md" />}
			<Skeleton className="h-16 rounded-lg" />
			<Skeleton className="h-16 rounded-lg" />
		</div>
	);
}

function FocusRecord(props: {
	readonly onMissing: () => void;
	readonly input: TrackerPageInput;
	readonly onPage: (page: TrackerPageData) => void;
}) {
	const t = useT();
	const query = useRyotQuery(trackerPageQuery, props.input, { refreshOnMutation: false });
	const unavailable =
		query.error !== null && trackerEditFailure(query.error).kind === "unavailable";
	const settle = useEffectEvent((page: undefined | TrackerPageData, gone: boolean) => {
		if (page !== undefined) {
			props.onPage(page);
		} else if (gone) {
			props.onMissing();
		}
	});
	useEffect(() => settle(query.data, unavailable), [query.data, unavailable]);
	return query.isError && !unavailable ? (
		<StatusMessage
			tone="error"
			action={{ onClick: query.refetch, label: t(kernelMessage("common.action.try-again")) }}
		>
			{t(kernelMessage("client.records.load-failed"))}
		</StatusMessage>
	) : null;
}

function DraftNotice(props: {
	readonly draft: TrackerDraft;
	readonly onResume: () => void;
	readonly onDiscard: () => void;
}) {
	const t = useT();
	const { draft } = props;
	const unconfirmed = draft.pending.length > 0;
	let message = kernelMessage("client.records.draft.unsaved-unnamed");
	if (draft.item !== null) {
		message = kernelMessage(
			unconfirmed ? "client.records.draft.unconfirmed" : "client.records.draft.unsaved",
			{ item: draft.item.name },
		);
	}
	return (
		<Notice
			tone={unconfirmed ? "warning" : "info"}
			icon={<AppIcon name={unconfirmed ? "circle-alert" : "pencil"} />}
			action={
				<div className="flex shrink-0 items-center gap-1">
					<Button size="sm" variant="ghost" onClick={props.onDiscard}>
						{t(kernelMessage("client.records.draft.discard"))}
					</Button>
					<Button size="sm" variant="secondary" onClick={props.onResume}>
						{t(kernelMessage("client.records.draft.resume"))}
					</Button>
				</div>
			}
		>
			{t(message)}
		</Notice>
	);
}

function EntryList(props: {
	readonly showItem: boolean;
	readonly definition: TrackerDefinition;
	readonly entries: readonly TrackerRecordEntry[];
	readonly onShare: (entry: TrackerRecordEntry) => void;
	readonly onOpen: undefined | ((entry: TrackerRecordEntry) => void);
}) {
	const t = useT();
	const formatters = useFormatters();
	return (
		<RowGroup>
			<ul className="divide-y divide-border">
				{props.entries.map((entry) => {
					const when = formatDateTime(formatters, entry.occurredAt);
					const answers = answerSummary(t, formatters, props.definition, entry.answers);
					const content = (
						<span className="grid min-w-0 flex-1 gap-1.5">
							<span className="flex min-w-0 items-baseline justify-between gap-3">
								<span className="min-w-0 truncate text-body font-medium text-text">
									{props.showItem ? entry.itemName : when}
								</span>
								{props.showItem ? (
									<span className="shrink-0 text-label text-text-muted">{when}</span>
								) : null}
							</span>
							{answers.length > 0 ? <AnswerList answers={answers} /> : null}
						</span>
					);
					return (
						<li key={entry.id} className="flex items-center">
							{props.onOpen === undefined ? (
								<div className="flex min-w-0 flex-1 px-4 py-3">{content}</div>
							) : (
								<button
									type="button"
									className={rowButtonClassName}
									onClick={() => props.onOpen?.(entry)}
								>
									{content}
								</button>
							)}
							{answers.length > 0 ? (
								<IconButton
									className="mr-2 shrink-0"
									onClick={() => props.onShare(entry)}
									label={t(
										kernelMessage("client.sharing.open-label", { when, item: entry.itemName }),
									)}
								>
									<AppIcon name="share" />
								</IconButton>
							) : null}
						</li>
					);
				})}
			</ul>
		</RowGroup>
	);
}

function ItemHistory(props: {
	readonly writable: boolean;
	readonly onClose: () => void;
	readonly item: TrackerRecordItem;
	readonly placement: "side" | "sheet";
	readonly definition: TrackerDefinition;
	readonly onOpen: (overlay: Overlay) => void;
}) {
	const t = useT();
	const { item } = props;
	const query = useRecordPages({ itemId: item.id, trackerId: props.definition.id }, "history");
	const entries = paginationItems(
		query.pages,
		(page) => page.entries,
		(entry) => entry.id,
	);
	return (
		<Dialog
			onClose={props.onClose}
			placement={props.placement}
			title={formatDisplayText(t, item.name)}
			closeLabel={t(kernelMessage("common.action.close"))}
		>
			<div className="grid gap-4">
				{props.writable ? (
					<div className="-mx-1 flex flex-wrap items-center gap-1">
						<Button size="sm" onClick={() => props.onOpen({ item, kind: "entry" })}>
							<AppIcon name="plus" />
							{t(kernelMessage("client.records.entry.log"))}
						</Button>
						<Button size="sm" variant="ghost" onClick={() => props.onOpen({ item, kind: "name" })}>
							<AppIcon name="pencil" />
							{t(kernelMessage("client.records.item.rename"))}
						</Button>
						<Button size="sm" variant="ghost" onClick={() => props.onOpen({ item, kind: "merge" })}>
							<AppIcon name="layers-3" />
							{t(kernelMessage("client.records.merge"))}
						</Button>
					</div>
				) : null}
				{query.isError ? (
					<StatusMessage
						tone="error"
						action={{ onClick: query.retry, label: t(kernelMessage("common.action.try-again")) }}
					>
						{t(kernelMessage("client.records.history.load-failed"))}
					</StatusMessage>
				) : null}
				{query.isPending ? <RecordsSkeleton rows /> : null}
				{query.isSuccess && entries.length === 0 ? (
					<EmptyState
						icon={<AppIcon size="lg" name="history" />}
						title={t(kernelMessage("client.records.history.empty"))}
					/>
				) : null}
				{entries.length > 0 ? (
					<EntryList
						showItem={false}
						entries={entries}
						definition={props.definition}
						onShare={(entry) => props.onOpen({ entry, kind: "share" })}
						onOpen={props.writable ? (entry) => props.onOpen({ entry, kind: "entry" }) : undefined}
					/>
				) : null}
				{query.hasNextPage ? (
					<LoadMoreButton onClick={query.loadMore} isFetchingNextPage={query.isFetchingNextPage} />
				) : null}
			</div>
		</Dialog>
	);
}
