import type { ContractSuccess } from "@ryot-io/contract/client";
import type { PublishedContent, PublishedItem } from "@ryot-io/contract/modules/publishing/schemas";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, Dialog, IconButton, LoadMoreButton, SearchField } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { readAllPages } from "@ryot-io/ryotql/paging";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect } from "effect";
import { useState } from "react";

import { PublishedPlot } from "./plot";

function Percentage({ value }: { readonly value: number }) {
	const format = useFormatters().number({ style: "percent", maximumFractionDigits: 2 });
	return <span className="font-semibold tabular-nums">{format.format(value / 100)}</span>;
}
function ItemDetails({ item }: { readonly item: PublishedItem }) {
	const formatters = useFormatters();
	if (item.value !== undefined) {
		return <p>{formatters.number().format(item.value)}</p>;
	}
	return (
		<div className="grid gap-4">
			{item.image ? <img alt="" src={item.image} className="max-h-80 rounded-lg" /> : null}
			{item.percent === undefined ? null : <Percentage value={item.percent} />}
			{item.detail ? <p className="whitespace-pre-wrap break-words">{item.detail}</p> : null}
		</div>
	);
}

function SeriesTable({
	rows,
	section,
	complete,
}: {
	readonly complete: boolean;
	readonly rows: readonly PublishedItem[];
	readonly section: undefined | NonNullable<PublishedContent["sections"]>[number];
}) {
	const formatters = useFormatters();
	const day = formatters.dateTime({ timeZone: "UTC", dateStyle: "medium" });
	const plot = complete && rows.length > 1 && rows.length <= 48 ? section?.plot : undefined;
	const largest = Math.max(1, ...rows.map((row) => Math.abs(row.value ?? 0)));
	const compact = formatters.dateTime({ month: "short", day: "numeric", timeZone: "UTC" });
	const label = (name: string, format = day) =>
		name.endsWith("T00:00:00.000Z") && Number.isFinite(Date.parse(name))
			? format.format(new Date(name))
			: name;
	return (
		<>
			{plot && section ? (
				<PublishedPlot
					plot={plot}
					title={section.heading}
					points={rows.map((row) => ({
						value: row.value ?? 0,
						label: label(row.name),
						tick: label(row.name, compact),
					}))}
				/>
			) : null}
			<table className="w-full text-left tabular-nums">
				<tbody>
					{rows.map((row) => (
						<tr key={row.key} className="border-b border-border">
							<th scope="row" className="py-2 pr-3 font-medium break-words">
								{label(row.name)}
							</th>
							{!plot ? (
								<td className="w-1/2">
									<div
										aria-hidden="true"
										className="h-2 rounded-full bg-brand"
										style={{ width: `${(Math.abs(row.value ?? 0) / largest) * 100}%` }}
									/>
								</td>
							) : null}
							<td className="pl-3 text-right">{formatters.number().format(row.value ?? 0)}</td>
						</tr>
					))}
				</tbody>
			</table>
		</>
	);
}

const itemTitle = (name: string) => Text(name);
const batch = 24;
export function PageContent({
	remove,
	content,
	visitor,
}: {
	readonly content: PublishedContent;
	readonly remove?: (key: string) => void;
	readonly visitor?: {
		readonly next: null | string;
		readonly initial: undefined | PublishedItem;
		readonly copy: (key: string) => Effect.Effect<void, unknown>;
		readonly open: (key: string) => Effect.Effect<undefined | PublishedItem, unknown>;
		readonly load: (after: string) => Effect.Effect<ContractSuccess<"visitors", "read">, unknown>;
	};
}) {
	const t = useT();
	const formatters = useFormatters();
	const [groups] = useState(() =>
		Array.from([undefined, ...(content.sections ?? [])], (section) => ({
			section,
			key: createUuid(),
		})),
	);
	const [grid, setGrid] = useState(
		content.layout ? content.layout === "grid" : content.items.some((item) => item.image !== null),
	);
	const [sort, setSort] = useState(false);
	const [search, setSearch] = useState("");
	const [limit, setLimit] = useState(batch);
	const [detail, setDetail] = useState(visitor?.initial);
	const [items, setItems] = useState(content.items);
	const [next, setNext] = useState(visitor?.next ?? null);
	const [isFetchingNextPage, setFetching] = useState(false);
	const [unavailable, setUnavailable] = useState(false);
	const [copied, setCopied] = useState(false);
	const [pending, setPending] = useState(false);
	const open = (item: PublishedItem) => {
		setCopied(false);
		if (!visitor) {
			setDetail(item);
			return;
		}
		setPending(true);
		void Effect.runPromise(
			visitor.open(item.key).pipe(
				Effect.match({
					onFailure: () => setUnavailable(true),
					onSuccess: (value) => {
						if (value) {
							setDetail(value);
						} else {
							setUnavailable(true);
						}
					},
				}),
				Effect.ensuring(Effect.sync(() => setPending(false))),
			),
		);
	};
	const more = (all: boolean) => {
		if (!next || !visitor || isFetchingNextPage) {
			return;
		}
		setFetching(true);
		const load = visitor.load;
		const read: Effect.Effect<
			Pick<ContractSuccess<"visitors", "read">, "items" | "nextCursor">,
			unknown
		> = all
			? readAllPages(
					Effect.fnUntraced(function* (after) {
						const result = yield* load(after ?? next);
						return {
							items: result.items,
							pageInfo: { nextCursor: result.nextCursor, hasMore: result.nextCursor !== null },
						};
					}),
				).pipe(Effect.map((result) => ({ nextCursor: null, items: result.items })))
			: load(next);
		void Effect.runPromise(
			read.pipe(
				Effect.match({
					onFailure: () => setUnavailable(true),
					onSuccess: (result) => {
						setItems((current) => [...current, ...result.items]);
						setNext(result.nextCursor);
						if (!all) {
							setLimit((current) => current + batch);
						}
					},
				}),
				Effect.ensuring(Effect.sync(() => setFetching(false))),
			),
		);
	};
	if (unavailable) {
		return <p role="alert">{t(kernelMessage("error.publishing.unavailable"))}</p>;
	}
	const single = items.at(0);
	const intro = content.intro ? (
		<p className="text-body whitespace-pre-wrap break-words text-text-muted">{content.intro}</p>
	) : null;
	if (single && items.length === 1 && !next && !content.sections?.length) {
		return (
			<section className="grid min-w-0 gap-4">
				<h1 className="text-title font-semibold text-text break-words">{content.title}</h1>
				{intro}
				{single.name !== content.title ? (
					<h2 className="text-heading font-semibold break-words">{single.name}</h2>
				) : null}
				<ItemDetails item={single} />
			</section>
		);
	}
	const browsable = items.filter((item) => item.value === undefined).length;
	const browse = Boolean(next) || browsable > 4 || (!content.sections?.length && browsable > 1);
	const filtered = items.filter((item) =>
		item.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
	);
	if (sort) {
		filtered.sort((a, b) => formatters.compareText(a.name, b.name));
	}
	const visible = filtered.slice(0, limit);

	return (
		<section className="grid min-w-0 gap-5">
			<header className="grid gap-2">
				<h1 className="text-title font-semibold text-text break-words">{content.title}</h1>
				{intro}
				{!next && browse ? (
					<p className="text-label text-text-muted">
						{t(kernelMessage("sdk.browser.item-count", { count: browsable }))}
					</p>
				) : null}
			</header>
			{browse ? (
				<div className="flex flex-wrap items-center gap-2">
					<SearchField
						value={search}
						className="flex-1 basis-36"
						label={t(kernelMessage("common.action.search"))}
						placeholder={t(kernelMessage("common.action.search"))}
						onChange={(value) => {
							setSearch(value);
							more(true);
							setLimit(batch);
						}}
					/>
					<Button
						variant="secondary"
						aria-pressed={sort}
						disabled={isFetchingNextPage}
						onClick={() => {
							more(true);
							setSort(!sort);
						}}
					>
						<AppIcon name="arrow-up-down" />
						{t(
							sort
								? kernelMessage("client.publishing.sort")
								: kernelMessage("client.publishing.order"),
						)}
					</Button>
					<IconButton
						onClick={() => setGrid(!grid)}
						label={t(
							grid
								? kernelMessage("client.publishing.list")
								: kernelMessage("client.publishing.grid"),
						)}
					>
						<AppIcon name={grid ? "list" : "grid"} />
					</IconButton>
				</div>
			) : null}
			{filtered.length === 0 ? (
				<p className="py-8 text-center text-text-muted">
					{t(kernelMessage("client.publishing.none"))}
				</p>
			) : null}
			{groups.map(({ key, section }, index) => {
				const rows = visible.filter((item) => (item.section ?? 0) === index);
				const feature =
					!next &&
					rows.length === 1 &&
					rows[0]?.value === undefined &&
					(rows[0]?.percent !== undefined || rows[0]?.detail)
						? rows[0]
						: undefined;
				if (!rows.length && (!section || search.trim() || next || limit < filtered.length)) {
					return null;
				}
				return (
					<div key={key} className="grid min-w-0 gap-3">
						{section ? (
							<header className="grid gap-2 pt-4">
								<h2 className="text-heading font-semibold break-words">{section.heading}</h2>
								{section.body ? (
									<p className="whitespace-pre-wrap break-words">{section.body}</p>
								) : null}
							</header>
						) : null}
						{rows[0]?.value !== undefined ? (
							<SeriesTable
								rows={rows}
								section={section}
								complete={!next && !sort && !search.trim() && limit >= filtered.length}
							/>
						) : null}
						{feature ? (
							<button
								type="button"
								disabled={pending}
								onClick={() => open(feature)}
								className="group grid gap-2 border-y border-border py-4 text-left"
							>
								<span className="flex items-center gap-3">
									{feature.image ? (
										<img alt="" src={feature.image} className="size-12 rounded-md object-cover" />
									) : null}
									<span className="min-w-0 flex-1 font-semibold break-words group-hover:text-brand-text">
										{feature.name}
									</span>
									{feature.percent === undefined ? null : <Percentage value={feature.percent} />}
									<AppIcon name="chevron-right" className="text-text-muted" />
								</span>
								{feature.detail ? (
									<span className="max-w-prose whitespace-pre-wrap break-words">
										{feature.detail}
									</span>
								) : null}
							</button>
						) : null}
						{!feature && rows[0]?.value === undefined && rows.length ? (
							<div
								className={
									grid
										? "grid grid-cols-2 gap-x-5 gap-y-6 sm:grid-cols-3"
										: "divide-y divide-border border-y border-border"
								}
							>
								{rows.map((item) => (
									<button
										type="button"
										key={item.key}
										disabled={pending}
										onClick={() => open(item)}
										className={
											grid
												? "group flex min-w-0 flex-col gap-2 text-left"
												: "group flex w-full min-w-0 items-center gap-3 py-4 text-left hover:bg-hover"
										}
									>
										{item.image ? (
											<img
												alt=""
												src={item.image}
												className={
													grid
														? "aspect-2/3 w-full rounded-lg bg-surface-2 object-cover shadow-small"
														: "size-12 rounded-md object-cover"
												}
											/>
										) : null}
										{grid && !item.image ? (
											<span className="w-full border-t border-border" />
										) : null}
										<span
											className={
												grid
													? "text-heading font-semibold break-words group-hover:text-brand-text"
													: "min-w-0 flex-1 font-semibold break-words group-hover:text-brand-text"
											}
										>
											{item.name}
										</span>
										{item.percent === undefined ? null : <Percentage value={item.percent} />}
										{item.detail ? (
											<span
												className={
													grid
														? "line-clamp-2 text-label break-words text-text-muted"
														: "line-clamp-2 max-w-1/3 text-right text-label break-words text-text-muted tabular-nums"
												}
											>
												{item.detail}
											</span>
										) : null}
										{grid ? null : <AppIcon name="chevron-right" className="text-text-muted" />}
									</button>
								))}
							</div>
						) : null}
					</div>
				);
			})}
			{next || limit < filtered.length ? (
				<LoadMoreButton
					isFetchingNextPage={isFetchingNextPage}
					onClick={() => {
						if (limit < filtered.length) {
							setLimit(limit + batch);
						} else {
							more(Boolean(search) || sort);
						}
					}}
				/>
			) : null}
			{detail ? (
				<Dialog
					title={itemTitle(detail.name)}
					onClose={() => setDetail(undefined)}
					closeLabel={t(kernelMessage("common.action.close"))}
					footer={
						visitor ? (
							<Button
								variant="secondary"
								onClick={() =>
									void Effect.runPromise(
										visitor
											.copy(detail.key)
											.pipe(
												Effect.match({
													onSuccess: () => setCopied(true),
													onFailure: () => setCopied(false),
												}),
											),
									)
								}
							>
								<AppIcon name={copied ? "check" : "link"} />
								{t(
									copied
										? kernelMessage("client.publishing.saved")
										: kernelMessage("client.publishing.copy"),
								)}
							</Button>
						) : null
					}
				>
					<ItemDetails item={detail} />
					{remove ? (
						<Button variant="danger" onClick={() => remove(detail.key)}>
							{t(kernelMessage("client.publishing.remove"))}
						</Button>
					) : null}
				</Dialog>
			) : null}
		</section>
	);
}
