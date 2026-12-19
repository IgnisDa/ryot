import type {
	PublishedItem,
	PublishedSection,
	VisitorRowsResult,
} from "@ryot-io/contract/modules/publishing/schemas";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	durationUnit,
	LoadMoreButton,
	measureUnit,
	MetricGrid,
	SearchField,
	Shelf,
	Skeleton,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { EntityArtWell } from "@ryot-io/plugin-ui-sdk/sync";
import { DataTable } from "@ryot-io/plugin-ui-sdk/table";
import clsx from "clsx";
import { Effect } from "effect";
import { lazy, type ReactNode, Suspense, useState } from "react";

import {
	ItemCaption,
	ItemDetails,
	ownText,
	Period,
	PublishedAnswer,
	shownColumns,
	usePublishedText,
} from "./values";

const Series = lazy(() => import("./series"));

/** Short lists fit on the screen, so they need no search. */
const SEARCHABLE_ITEMS = 12;

/** What a visitor can do with a page. The owner's previews have no actions. */
export type PageActions = {
	readonly open: (section: PublishedSection, item: PublishedItem) => void;
	readonly more: (
		section: string,
		after: string,
	) => Effect.Effect<typeof VisitorRowsResult.Type, unknown>;
};

type SectionProps = {
	readonly title: string;
	readonly compact: boolean;
	readonly section: PublishedSection;
	readonly actions?: undefined | PageActions;
};

export function Artwork({
	item,
	className,
}: {
	readonly className: string;
	readonly item: PublishedItem;
}) {
	return (
		<EntityArtWell
			monogram={item.name}
			className={className}
			url={item.image ?? undefined}
			state={item.image ? "ready" : "absent"}
		/>
	);
}

function Opener({
	item,
	section,
	actions,
	children,
	className,
}: Pick<SectionProps, "actions" | "section"> & {
	readonly className: string;
	readonly children: ReactNode;
	readonly item: PublishedItem;
}) {
	return actions ? (
		<button
			type="button"
			onClick={() => actions.open(section, item)}
			className={clsx("group text-left hover:text-brand-text", className)}
		>
			{children}
		</button>
	) : (
		<div className={className}>{children}</div>
	);
}

function Tile({
	item,
	section,
	actions,
}: { readonly item: PublishedItem } & Omit<SectionProps, "title" | "compact">) {
	return (
		<Opener
			item={item}
			section={section}
			actions={actions}
			className="flex w-full min-w-0 flex-col gap-2"
		>
			<Artwork item={item} className="aspect-2/3 w-full rounded-lg" />
			<span className="grid w-full min-w-0 gap-0.5">
				<span className="line-clamp-2 font-semibold break-words">{item.name}</span>
				<ItemCaption
					item={item}
					columns={section.columns}
					className="grid min-w-0 gap-0.5 text-label text-text-muted"
				/>
			</span>
		</Opener>
	);
}

const alignsEnd = new Set(["date", "number", "rating"]);

type Items = Omit<SectionProps, "title" | "compact"> & { readonly items: readonly PublishedItem[] };

export function SectionContent(props: SectionProps) {
	const { section } = props;
	return (
		<div className="@container grid min-w-0 gap-5">
			{section.heading || section.body || section.period ? (
				<header className="grid min-w-0 gap-1.5">
					{section.heading ? (
						<h2 className="text-metric font-semibold text-balance break-words">
							{section.heading}
						</h2>
					) : null}
					{section.body ? (
						<p className="max-w-prose leading-relaxed whitespace-pre-wrap break-words">
							{section.body}
						</p>
					) : null}
					{section.period ? (
						<Period
							period={section.period}
							measure={section.kind === "series" ? section.columns.at(1)?.label : undefined}
						/>
					) : null}
				</header>
			) : null}
			<SectionBody {...props} />
		</div>
	);
}

function TotalsSection({ section, compact }: SectionProps) {
	const text = usePublishedText();
	const totals = section.items.at(0);
	return totals ? (
		<MetricGrid
			variant="tiles"
			compact={compact}
			metrics={section.columns.map(({ id, unit, label }) => {
				const value = totals.values[id];
				return {
					key: id,
					label: text(label),
					value: typeof value === "number" ? value : null,
					unit: unit ? durationUnit(unit) : measureUnit(""),
				};
			})}
		/>
	) : null;
}

/** Items that belong to another, such as the exercises of a routine, in their own order. */
function Steps({ items }: { readonly items: readonly PublishedItem[] }) {
	return (
		<ol className="divide-y divide-border border-y border-border">
			{items.map((item, index) => (
				<li key={item.key} className="flex items-center gap-4 py-3">
					<span className="w-6 shrink-0 text-right text-label text-text-muted tabular-nums">
						{index + 1}
					</span>
					{item.image === null ? null : (
						<Artwork item={item} className="size-14 shrink-0 rounded-md" />
					)}
					<span className="min-w-0 font-medium break-words">{item.name}</span>
				</li>
			))}
		</ol>
	);
}

function EntrySection({ section }: SectionProps) {
	const text = usePublishedText();
	const entry = section.items.at(0);
	if (!entry) {
		return null;
	}
	return (
		<div className="grid min-w-0 gap-6">
			<ItemDetails item={entry} columns={section.columns} />
			{section.columns.map((column) => {
				const items = section.items.filter(({ part }) => part === column.id);
				return items.length > 0 ? (
					<div key={column.id} className="grid min-w-0 gap-2">
						<h3 className="text-label text-text-muted">{text(column.label)}</h3>
						<ul className="grid grid-cols-2 gap-3 @md:grid-cols-3">
							{items.map((item) => (
								<li key={item.key}>
									<Artwork item={item} className="aspect-square w-full rounded-lg" />
								</li>
							))}
						</ul>
					</div>
				) : null;
			})}
		</div>
	);
}

function ItemList({
	items,
	section,
	actions,
}: Omit<SectionProps, "title" | "compact"> & { readonly items: readonly PublishedItem[] }) {
	const illustrated = items.some(({ image }) => image !== null);
	return (
		<ul className="divide-y divide-border border-y border-border">
			{items.map((item) => (
				<li key={item.key}>
					<Opener
						item={item}
						section={section}
						actions={actions}
						className="flex w-full items-center gap-4 py-3"
					>
						{illustrated ? <Artwork item={item} className="h-16 w-11 shrink-0 rounded-sm" /> : null}
						<span className="grid min-w-0 flex-1 gap-0.5">
							<span className="font-semibold break-words">{item.name}</span>
							<ItemCaption
								item={item}
								columns={section.columns}
								className="flex min-w-0 flex-wrap gap-x-4 gap-y-0.5 text-label text-text-muted"
							/>
						</span>
					</Opener>
				</li>
			))}
		</ul>
	);
}

function ItemSection({ title, section }: SectionProps) {
	const text = usePublishedText();
	const item = section.items.at(0);
	if (!item) {
		return null;
	}
	const named = item.name !== title && item.name !== section.heading;
	const details = shownColumns(section.columns, item).length > 0;
	return (
		<article className="grid min-w-0 gap-8">
			{item.image !== null || named || details ? (
				<div className="flex min-w-0 flex-col gap-5 @md:flex-row @md:gap-8">
					{item.image === null ? null : (
						<Artwork item={item} className="w-36 shrink-0 self-start rounded-lg @md:w-48" />
					)}
					<div className="grid min-w-0 flex-1 content-start gap-4">
						{named ? <h3 className="text-heading font-semibold break-words">{item.name}</h3> : null}
						<ItemDetails item={item} columns={section.columns} />
					</div>
				</div>
			) : null}
			{section.columns.map((column) => {
				const items = section.items.filter(({ part }) => part === column.id);
				return items.length > 0 ? (
					<div key={column.id} className="grid min-w-0 gap-3">
						<h3 className="text-heading font-semibold">{text(column.label)}</h3>
						<Steps items={items} />
					</div>
				) : null;
			})}
		</article>
	);
}

const tableColumns = (
	{ items, section, actions }: Items,
	nameLabel: Text,
	text: ReturnType<typeof usePublishedText>,
) => {
	const illustrated = items.some(({ image }) => image !== null);
	return [
		{
			id: "name",
			rowHeader: true,
			header: nameLabel,
			cell: (item: PublishedItem) => (
				<Opener
					item={item}
					section={section}
					actions={actions}
					className="flex min-w-40 items-center gap-3 font-semibold text-text"
				>
					{illustrated ? <Artwork item={item} className="h-12 w-8 shrink-0 rounded-sm" /> : null}
					<span className="min-w-0 break-words">{item.name}</span>
				</Opener>
			),
		},
		...section.columns.map((column) => ({
			id: column.id,
			header: text(column.label),
			...(alignsEnd.has(column.type) ? { align: "end" as const } : {}),
			cell: (item: PublishedItem) => (
				<PublishedAnswer column={column} value={item.values[column.id]} />
			),
		})),
	];
};

function ItemTable(props: Items) {
	const t = useT();
	const text = usePublishedText();
	return (
		<DataTable
			data={props.items}
			getRowId={({ key }) => key}
			columns={tableColumns(props, t(kernelMessage("client.shared-page.name")), text)}
			{...(props.section.columns.length > 2 ? { minWidth: "md" as const } : {})}
		/>
	);
}

function SectionBody(props: SectionProps) {
	const { title, section, compact } = props;
	const first = section.items.at(0);
	switch (section.kind) {
		case "list":
			return <ListSection {...props} />;
		case "item":
			return <ItemSection {...props} />;
		case "link":
			return section.url === undefined ? null : (
				<a
					target="_blank"
					href={section.url}
					rel="noopener noreferrer nofollow"
					className="inline-flex w-fit max-w-full items-center gap-2 font-medium text-brand-text underline underline-offset-4"
				>
					<span className="min-w-0 truncate">{new URL(section.url).hostname}</span>
					<AppIcon size="sm" name="external-link" className="shrink-0" />
				</a>
			);
		case "text":
			break;
		case "entry":
			return <EntrySection {...props} />;
		case "photo":
			return first?.image ? (
				<img
					src={first.image}
					alt={section.heading ?? section.body ?? ""}
					className="max-h-160 w-full rounded-lg object-contain"
				/>
			) : null;
		case "totals":
			return <TotalsSection {...props} />;
		case "series":
			return (
				<Suspense fallback={<Skeleton className="h-64 rounded-lg" />}>
					<Series section={section} compact={compact} name={ownText(section.heading ?? title)} />
				</Suspense>
			);
	}
	return null;
}

function ListSection({ title, section, actions, compact }: SectionProps) {
	const t = useT();
	const [search, setSearch] = useState("");
	const [failed, setFailed] = useState(false);
	const [loading, setLoading] = useState(false);
	const [loaded, setLoaded] = useState<{
		readonly next: null | string;
		readonly items: readonly PublishedItem[];
	}>({ items: [], next: section.next });
	const items = [...section.items, ...loaded.items];
	const term = search.trim().toLocaleLowerCase();
	const found = items.filter(({ name }) => name.toLocaleLowerCase().includes(term));
	const load = (all: boolean) => {
		if (!actions || loading) {
			return;
		}
		setFailed(false);
		setLoading(true);
		const step = (
			after: null | string,
			read: readonly PublishedItem[],
		): Effect.Effect<typeof loaded, unknown> =>
			after === null
				? Effect.succeed({ next: null, items: read })
				: Effect.flatMap(actions.more(section.id, after), (result) => {
						const collected = [...read, ...result.items];
						return all
							? step(result.next, collected)
							: Effect.succeed({ items: collected, next: result.next });
					});
		void Effect.runPromise(
			step(loaded.next, loaded.items).pipe(
				Effect.match({ onSuccess: setLoaded, onFailure: () => setFailed(true) }),
				Effect.ensuring(Effect.sync(() => setLoading(false))),
			),
		);
	};
	const illustrated = items.some(({ image }) => image !== null);
	const show =
		!illustrated && (section.show === "gallery" || section.show === "shelf")
			? "list"
			: (section.show ?? "list");
	const body = () => {
		const shared = { section, actions, items: found };
		switch (show) {
			case "list":
				return <ItemList {...shared} />;
			case "table":
				return <ItemTable {...shared} />;
			case "shelf":
				return (
					<Shelf compact={compact} label={ownText(section.heading ?? title)}>
						{found.map((item) => (
							<div key={item.key} className="w-32 @lg:w-40">
								<Tile item={item} section={section} actions={actions} />
							</div>
						))}
					</Shelf>
				);
			case "gallery":
				break;
		}
		return (
			<ul className="grid grid-cols-2 items-start gap-x-4 gap-y-6 @md:grid-cols-3 @2xl:grid-cols-4 @4xl:grid-cols-5">
				{found.map((item) => (
					<li key={item.key} className="min-w-0">
						<Tile item={item} section={section} actions={actions} />
					</li>
				))}
			</ul>
		);
	};
	const searchable =
		actions !== undefined &&
		show !== "shelf" &&
		(items.length > SEARCHABLE_ITEMS || loaded.next !== null);
	return (
		<div className="grid min-w-0 gap-4">
			{searchable ? (
				<SearchField
					value={search}
					className="w-full @md:max-w-xs"
					label={t(kernelMessage("common.action.search"))}
					onChange={(value) => {
						setSearch(value);
						if (value.trim() !== "" && loaded.next !== null) {
							load(true);
						}
					}}
				/>
			) : null}
			{found.length === 0 && !loading ? (
				<p role="status" className="py-8 text-center text-text-muted">
					{t(kernelMessage("client.shared-page.no-matches"))}
				</p>
			) : (
				body()
			)}
			{failed ? (
				<p role="alert" className="text-label text-danger">
					{t(kernelMessage("client.shared-page.more-failed"))}
				</p>
			) : null}
			{loaded.next === null || !actions ? null : (
				<LoadMoreButton isFetchingNextPage={loading} onClick={() => load(term !== "")} />
			)}
		</div>
	);
}
