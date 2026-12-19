import type { PublishedContent, PublishedItem } from "@ryot-io/contract/modules/publishing/schemas";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, IconButton, LoadMoreButton, SearchField } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { EntityArtWell } from "@ryot-io/plugin-ui-sdk/sync";
import { useState } from "react";

export type ItemActions = {
	readonly pending: boolean;
	readonly open: (item: PublishedItem) => void;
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
			fit="contain"
			monogram={item.name}
			className={className}
			url={item.image ?? undefined}
			state={item.image ? "ready" : "absent"}
		/>
	);
}

const batch = 24;
export function Library({
	rows,
	open,
	load,
	layout,
	pending,
	complete,
	fetching,
}: ItemActions & {
	readonly complete: boolean;
	readonly fetching: boolean;
	readonly load: (all: boolean) => void;
	readonly rows: readonly PublishedItem[];
	readonly layout: PublishedContent["layout"];
}) {
	const t = useT();
	const formatters = useFormatters();
	const [layoutChoice, setLayout] = useState(layout);
	const [search, setSearch] = useState("");
	const [sort, setSort] = useState(false);
	const [limit, setLimit] = useState(batch);
	const illustrated = rows.some((item) => item.image);
	const grid = layoutChoice
		? layoutChoice === "grid"
		: rows.at(0)?.format === "gallery" && illustrated;
	const term = search.trim().toLocaleLowerCase();
	const filtered = rows.filter((item) => item.name.toLocaleLowerCase().includes(term));
	if (sort) {
		filtered.sort((a, b) => formatters.compareText(a.name, b.name));
	}
	const visible = filtered.slice(0, limit);
	const controls = rows.length > 1 || !complete;
	return (
		<div className="@container grid min-w-0 gap-4">
			{controls ? (
				<div className="flex flex-wrap items-center gap-2">
					{rows.length > 4 || !complete ? (
						<SearchField
							value={search}
							className="min-w-0 flex-1 basis-28 @md:max-w-xs"
							label={t(kernelMessage("common.action.search"))}
							placeholder={t(kernelMessage("common.action.search"))}
							onChange={(value) => {
								setSearch(value);
								setLimit(batch);
								if (!complete && value.trim()) {
									load(true);
								}
							}}
						/>
					) : null}
					{complete ? (
						<span className="hidden text-label text-text-muted @md:inline">
							{t(kernelMessage("sdk.browser.item-count", { count: filtered.length }))}
						</span>
					) : null}
					<Button
						variant="secondary"
						className="ml-auto"
						aria-pressed={sort}
						disabled={fetching}
						onClick={() => {
							if (!complete) {
								load(true);
							}
							setSort(!sort);
							setLimit(batch);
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
						onClick={() => setLayout(grid ? "list" : "grid")}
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
			{!visible.length && !fetching ? (
				<p className="py-8 text-center text-text-muted">
					{t(kernelMessage("client.publishing.none"))}
				</p>
			) : null}
			<ul
				className={
					grid
						? "grid grid-cols-2 items-start gap-x-4 gap-y-6 @md:grid-cols-3 @2xl:grid-cols-4 @3xl:gap-x-6"
						: "divide-y divide-border border-y border-border"
				}
			>
				{visible.map((item) => (
					<li key={item.key} className="min-w-0">
						<button
							type="button"
							disabled={pending}
							onClick={() => open(item)}
							className={
								grid
									? "group flex w-full flex-col gap-1 text-left"
									: "group flex w-full items-center gap-3 py-3 text-left hover:bg-hover"
							}
						>
							{illustrated && grid ? (
								<span className="mb-2 flex w-full items-end justify-center">
									<Artwork
										item={item}
										className={
											item.image ? "w-full rounded-md shadow-small" : "aspect-2/3 w-full rounded-md"
										}
									/>
								</span>
							) : null}
							{illustrated && !grid ? (
								<Artwork item={item} className="h-16 w-12 shrink-0 rounded-sm" />
							) : null}
							<span
								className={
									grid
										? "w-full text-heading font-semibold break-words group-hover:text-brand-text"
										: "min-w-0 flex-1 font-semibold break-words group-hover:text-brand-text"
								}
							>
								{item.name}
							</span>
							{item.detail ? (
								<span
									className={
										grid
											? "line-clamp-2 w-full text-label break-words text-text-muted"
											: "line-clamp-2 max-w-1/3 text-right text-label break-words text-text-muted tabular-nums"
									}
								>
									{item.detail}
								</span>
							) : null}
							{!grid ? <AppIcon name="chevron-right" className="text-text-muted" /> : null}
						</button>
					</li>
				))}
			</ul>
			{limit < filtered.length || !complete ? (
				<LoadMoreButton
					isFetchingNextPage={fetching}
					onClick={() => {
						setLimit(limit + batch);
						if (limit >= filtered.length) {
							load(Boolean(term) || sort);
						}
					}}
				/>
			) : null}
		</div>
	);
}
