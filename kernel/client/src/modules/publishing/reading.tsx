import type { PublishedItem } from "@ryot-io/contract/modules/publishing/schemas";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";

import { Artwork, type ItemActions } from "./library";

type Rows = ItemActions & { readonly rows: readonly PublishedItem[] };

export function Detail({ item }: { readonly item: PublishedItem }) {
	const format = useFormatters();
	return (
		<div className="grid min-w-0 gap-4">
			{item.image ? (
				<Artwork item={item} className="mx-auto max-h-96 max-w-full rounded-lg" />
			) : null}
			{item.percent !== undefined ? (
				<strong className="text-metric text-brand-text">
					{format.number({ style: "percent", maximumFractionDigits: 2 }).format(item.percent / 100)}
				</strong>
			) : null}
			{item.detail ? (
				<p className="max-w-prose whitespace-pre-wrap break-words">
					<Answer item={item} />
				</p>
			) : null}
		</div>
	);
}

export function Sequence({ rows, open, pending }: Rows) {
	return (
		<ol className="divide-y divide-border border-y border-border">
			{rows.map((item) => (
				<li
					key={item.key}
					className="ml-7 list-decimal pl-2 marker:font-semibold marker:text-brand-text"
				>
					<button
						type="button"
						disabled={pending}
						onClick={() => open(item)}
						className="flex w-full items-center gap-4 py-4 text-left hover:text-brand-text"
					>
						{item.image ? <Artwork item={item} className="size-16 shrink-0 rounded-md" /> : null}
						<span className="min-w-0 flex-1 font-semibold break-words">{item.name}</span>
						<AppIcon name="chevron-right" className="text-text-muted" />
					</button>
				</li>
			))}
		</ol>
	);
}

export function Answers({ rows, open, pending }: Rows) {
	const groups: PublishedItem[][] = [];
	for (const item of rows) {
		const prior = groups.at(-1);
		if (
			(item.format === "photos" || item.format === "multiple") &&
			prior &&
			prior.at(0)?.name === item.name &&
			prior.at(0)?.format === item.format
		) {
			prior.push(item);
		} else {
			groups.push([item]);
		}
	}
	return (
		<dl className="@container divide-y divide-border border-y border-border">
			{groups.map((group) => {
				const first = group.at(0);
				if (!first) {
					return null;
				}
				const photos = first.format === "photos";
				const prose = first.format === "text" && (first.detail?.length ?? 0) > 64;
				return (
					<div
						key={first.key}
						className={
							photos || prose
								? "grid grid-cols-1 gap-2 py-4"
								: "grid gap-2 py-4 @md:grid-cols-3 @md:[&>dd]:col-span-2"
						}
					>
						<dt className="text-label font-medium break-words text-text-muted">{first.name}</dt>
						<dd
							className={photos ? "grid grid-cols-2 gap-2 @md:grid-cols-3" : "grid min-w-0 gap-1"}
						>
							{group.map((item) => (
								<button
									type="button"
									key={item.key}
									disabled={pending}
									onClick={() => open(item)}
									aria-label={photos ? item.name : undefined}
									className="min-w-0 text-left whitespace-pre-wrap break-words hover:text-brand-text"
								>
									{photos ? (
										<Artwork item={item} className="aspect-square w-full rounded-md" />
									) : (
										<Answer item={item} />
									)}
								</button>
							))}
						</dd>
					</div>
				);
			})}
		</dl>
	);
}
export function Story({
	item,
	open,
	title,
	intro,
	pending,
}: ItemActions & {
	readonly title?: string;
	readonly item: PublishedItem;
	readonly intro?: string | undefined;
}) {
	const format = useFormatters();
	const cover = item.image ? (
		<button
			type="button"
			disabled={pending}
			aria-label={item.name}
			onClick={() => open(item)}
			className={
				title ? "w-2/3 max-w-64 self-center @md:w-1/3" : "row-span-1 w-20 @md:row-span-2 @md:w-32"
			}
		>
			<Artwork item={item} className="w-full rounded-md shadow-small" />
		</button>
	) : null;
	if (title) {
		return (
			<div className="flex flex-col gap-5 @md:flex-row @md:items-center @md:gap-8">
				{cover}
				<div className="grid min-w-0 flex-1 gap-3">
					<h1 className="text-title font-bold text-balance break-words @xl:text-display">
						{title}
					</h1>
					{title !== item.name ? (
						<h2 className="text-heading font-semibold break-words">{item.name}</h2>
					) : null}
					{item.detail ? (
						<p className="text-heading break-words text-text-muted">{item.detail}</p>
					) : null}
					{intro ? (
						<p className="max-w-prose text-heading whitespace-pre-wrap break-words">{intro}</p>
					) : null}
				</div>
			</div>
		);
	}
	return (
		<article className="@container min-w-0">
			<div
				className={
					cover
						? "grid grid-cols-[auto_1fr] items-start gap-4 @md:grid-rows-[auto_1fr] @md:gap-x-6"
						: "grid gap-3"
				}
			>
				{cover}
				<div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2 self-center">
					<h3 className="min-w-0 text-heading font-semibold break-words @md:text-metric">
						<button
							type="button"
							disabled={pending}
							onClick={() => open(item)}
							className="text-left hover:text-brand-text"
						>
							{item.name}
						</button>
					</h3>
					{item.percent !== undefined ? (
						<strong className="text-metric font-semibold text-brand-text tabular-nums">
							{format
								.number({ style: "percent", maximumFractionDigits: 2 })
								.format(item.percent / 100)}
						</strong>
					) : null}
				</div>
				{item.detail ? (
					<p className="col-span-full min-w-0 max-w-prose leading-relaxed whitespace-pre-wrap break-words @md:col-span-1">
						{item.detail}
					</p>
				) : null}
			</div>
		</article>
	);
}
function Answer({ item }: { readonly item: PublishedItem }) {
	const t = useT();
	const format = useFormatters();
	const value = item.detail;
	if (!value) {
		return null;
	}
	if (item.format === "boolean") {
		return t(
			value === "true" ? kernelMessage("common.value.yes") : kernelMessage("common.value.no"),
		);
	}
	if (item.format === "date" && Number.isFinite(Date.parse(value))) {
		return format.dateTime({ timeZone: "UTC", dateStyle: "long" }).format(new Date(value));
	}
	if ((item.format === "number" || item.format === "rating") && Number.isFinite(Number(value))) {
		return format.number({ maximumSignificantDigits: 15 }).format(Number(value));
	}
	if (item.format === "location") {
		return (
			<span className="inline-flex items-center gap-2 tabular-nums">
				<AppIcon name="map-pin" />
				{value}
			</span>
		);
	}
	return value;
}
