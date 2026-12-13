import type {
	HistoryRow,
	Journal,
	JournalItem,
} from "@ryot-io/contract/modules/applications/history";
import type { AssetLocator, ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import { HttpUrl } from "@ryot-io/contract/schema/utils";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Formatters } from "@ryot-io/i18n/formatters";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { ManagedAssetProvider, useAssetUrl } from "@ryot-io/plugin-client-sdk/react";
import { Card, groupColors, groupColorVariable, ProgressBar, Shelf } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { Schema } from "effect";
import { type ReactNode, useId, useMemo, useState } from "react";

import { formatHistoryWhen } from "#/modules/history/presentation";
import { useEdge } from "#/modules/shell/authenticated-shell-context";
import { HISTORY_HREF } from "#/modules/shell/destinations";
import { PhotoGallery, PhotoThumbnail } from "#/modules/trackers/photo-gallery";

import { HomeLink } from "./home-link";

const isHttpUrl = Schema.is(HttpUrl);

const LINK =
	"rounded-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

const MAX_DETAILS = 3;

const percentText = (formatters: Formatters, progress: number) =>
	Text(formatters.number({ style: "percent", maximumFractionDigits: 0 }).format(progress / 100));

const entryHref = (key: string) => `${HISTORY_HREF}?${new URLSearchParams({ key })}`;

const safeImage = (image: null | undefined | AssetLocator) => {
	if (image?.type === "remote") {
		return isHttpUrl(image.url) ? image : undefined;
	}
	return image ?? undefined;
};

const journalAssets = (journal: Journal) =>
	[...journal.ongoing, ...journal.recent, ...journal.memories]
		.map((row) => row.image)
		.filter(
			(image): image is ManagedAssetLocator =>
				image !== null && image !== undefined && image.type !== "remote",
		);

export function JournalFeed(props: { readonly journal: Journal }) {
	const { journal } = props;
	const assets = useMemo(() => journalAssets(journal), [journal]);
	const recentKeys = new Set(journal.recent.map((row) => row.key));
	const memories = journal.memories.filter((row) => !recentKeys.has(row.key));
	if (journal.ongoing.length === 0 && journal.recent.length === 0 && memories.length === 0) {
		return null;
	}
	return (
		<ManagedAssetProvider assets={assets}>
			<div className="grid min-w-0 grid-cols-1 gap-8">
				<ContinueRail items={journal.ongoing} />
				<RecentMoments rows={journal.recent} />
				<Memories rows={memories} />
			</div>
		</ManagedAssetProvider>
	);
}

function Art(props: {
	readonly name: string;
	readonly titled?: boolean;
	readonly className: string;
	readonly image: null | undefined | AssetLocator;
}) {
	const url = useAssetUrl(safeImage(props.image));
	const [failedUrl, setFailedUrl] = useState<string>();
	if (url === undefined || url === failedUrl) {
		return <Jacket name={props.name} titled={props.titled} className={props.className} />;
	}
	return (
		<img
			alt=""
			src={url}
			key={url}
			loading="lazy"
			referrerPolicy="no-referrer"
			onError={() => setFailedUrl(url)}
			className={clsx(props.className, "bg-surface-2 object-cover")}
		/>
	);
}

const jacketSeed = (name: string) => {
	let hash = 2_166_136_261;
	for (const character of name) {
		hash = Math.imul(hash ^ (character.codePointAt(0) ?? 0), 16_777_619);
	}
	return hash >>> 0;
};

function MomentWhen(props: { readonly row: HistoryRow; readonly className?: string }) {
	const formatters = useFormatters();
	const when = formatHistoryWhen(formatters, props.row);
	const dateTime = props.row.localDate ?? props.row.occurredAt;
	return when === null || dateTime === null ? null : (
		<time dateTime={dateTime} className={clsx("tabular-nums", props.className)}>
			{when}
		</time>
	);
}

function ContinueRail(props: { readonly items: readonly JournalItem[] }) {
	const t = useT();
	const edge = useEdge();
	if (props.items.length === 0) {
		return null;
	}
	const title = t(kernelMessage("client.home.journal.continue"));
	return (
		<FeedSection title={title}>
			{() => (
				<Shelf label={title} className="min-w-0" compact={edge.compact}>
					{props.items.map((item) => (
						<ContinueTile item={item} key={item.entityId} compact={edge.compact} />
					))}
				</Shelf>
			)}
		</FeedSection>
	);
}

function Memories(props: { readonly rows: readonly HistoryRow[] }) {
	const t = useT();
	if (props.rows.length === 0) {
		return null;
	}
	return (
		<FeedSection title={t(kernelMessage("client.home.journal.memories"))}>
			{(headingId) => (
				<ul
					aria-labelledby={headingId}
					className="grid min-w-0 gap-3 @lg:grid-cols-2 @4xl:grid-cols-3"
				>
					{props.rows.map((row) => (
						<li key={row.key} className="min-w-0">
							<Memory row={row} />
						</li>
					))}
				</ul>
			)}
		</FeedSection>
	);
}

function FeedSection(props: {
	readonly title: string;
	readonly action?: ReactNode;
	readonly children: (headingId: string) => ReactNode;
}) {
	const headingId = useId();
	return (
		<section aria-labelledby={headingId} className="@container grid min-w-0 grid-cols-1 gap-3">
			<div className="flex min-w-0 items-baseline justify-between gap-3">
				<h2 id={headingId} className="text-label font-semibold text-text-muted">
					{props.title}
				</h2>
				{props.action}
			</div>
			{props.children(headingId)}
		</section>
	);
}

function RecentMoments(props: { readonly rows: readonly HistoryRow[] }) {
	const t = useT();
	if (props.rows.length === 0) {
		return null;
	}
	return (
		<FeedSection
			title={t(kernelMessage("client.home.journal.recent"))}
			action={
				<HomeLink
					href={HISTORY_HREF}
					className={clsx(
						LINK,
						"flex shrink-0 items-center gap-1 text-label font-medium text-text-muted hover:text-text",
					)}
				>
					{t(kernelMessage("client.home.journal.all-history"))}
					<AppIcon size="sm" name="chevron-right" />
				</HomeLink>
			}
		>
			{(headingId) => (
				<ul aria-labelledby={headingId} className="grid min-w-0 gap-3 @2xl:grid-cols-2">
					{props.rows.map((row) => (
						<li key={row.key} className="min-w-0">
							<Moment row={row} />
						</li>
					))}
				</ul>
			)}
		</FeedSection>
	);
}

function Memory(props: { readonly row: HistoryRow }) {
	const t = useT();
	const { row } = props;
	const title = formatDisplayText(t, row.title);
	const photo = row.photoIds?.[0];
	let visual = null;
	if (safeImage(row.image) !== undefined) {
		visual = <Art name={title} image={row.image} className="aspect-2/3 w-12 shrink-0 rounded-md" />;
	} else if (photo !== undefined) {
		visual = (
			<div className="w-16 shrink-0">
				<PhotoThumbnail id={photo} label={title} />
			</div>
		);
	}
	return (
		<Card className="flex h-full min-w-0 items-center gap-3">
			{visual}
			<div className="grid min-w-0 flex-1 gap-0.5">
				<MomentWhen row={row} className="text-label font-medium text-accent-text" />
				<HomeLink
					href={entryHref(row.key)}
					className={clsx(LINK, "line-clamp-2 text-body font-semibold break-words text-text")}
				>
					{title}
				</HomeLink>
				<span className="truncate text-label text-text-muted">
					{formatDisplayText(t, row.label)}
				</span>
			</div>
		</Card>
	);
}

function Jacket(props: {
	readonly name: string;
	readonly className: string;
	readonly titled?: boolean | undefined;
}) {
	const seed = jacketSeed(props.name);
	const color = groupColors[seed % groupColors.length] ?? "blue";
	const inverted = (seed >>> 4) % 2 === 1;
	return (
		<span
			aria-hidden="true"
			className={clsx(props.className, "relative isolate block overflow-hidden")}
			style={{
				color: groupColorVariable(color, { soft: inverted }),
				backgroundColor: groupColorVariable(color, { soft: !inverted }),
			}}
		>
			<svg
				viewBox="0 0 100 150"
				preserveAspectRatio="xMidYMax slice"
				className="absolute inset-0 -z-10 size-full"
			>
				<JacketMotif motif={(seed >>> 8) % 4} />
			</svg>
			{props.titled === true ? (
				<span className="flex h-full flex-col gap-2 p-3">
					<span className="h-0.5 w-6 shrink-0 rounded-pill bg-current opacity-60" />
					<span className="line-clamp-6 font-display text-label font-semibold text-balance break-words">
						{props.name}
					</span>
				</span>
			) : null}
		</span>
	);
}

function JacketMotif(props: { readonly motif: number }) {
	switch (props.motif) {
		case 0:
			return (
				<g fill="none" opacity="0.35" strokeWidth="1.5" stroke="currentColor">
					<circle r="28" cx="100" cy="150" />
					<circle r="44" cx="100" cy="150" />
					<circle r="60" cx="100" cy="150" />
					<circle r="76" cx="100" cy="150" opacity="0.5" />
				</g>
			);
		case 1:
			return (
				<g opacity="0.18" strokeWidth="5" stroke="currentColor">
					{[0, 14, 28, 42, 56].map((offset) => (
						<line y2="50" y1="150" key={offset} x1={offset - 20} x2={offset + 80} />
					))}
				</g>
			);
		case 2:
			return (
				<g fill="currentColor">
					<path opacity="0.16" d="M0 150 A50 50 0 0 1 100 150 Z" />
					<path opacity="0.22" d="M25 150 A25 25 0 0 1 75 150 Z" />
				</g>
			);
		default:
			return (
				<g opacity="0.3" fill="currentColor">
					{[0, 1, 2, 3, 4].flatMap((column) =>
						[0, 1, 2, 3].map((row) => (
							<circle r="1.6" cy={96 + row * 14} cx={14 + column * 18} key={`${column}-${row}`} />
						)),
					)}
				</g>
			);
	}
}

function Moment(props: { readonly row: HistoryRow }) {
	const t = useT();
	const { row } = props;
	const title = formatDisplayText(t, row.title);
	const details = row.details.slice(0, MAX_DETAILS);
	const photos = row.photoIds ?? [];
	return (
		<Card className="grid h-full min-w-0 content-start gap-3">
			<div className="flex min-w-0 items-start gap-3">
				{safeImage(row.image) === undefined ? null : (
					<Art name={title} image={row.image} className="aspect-2/3 w-10 shrink-0 rounded-md" />
				)}
				<div className="grid min-w-0 flex-1 content-start gap-1">
					<HomeLink
						href={entryHref(row.key)}
						className={clsx(LINK, "line-clamp-2 text-body font-semibold break-words text-text")}
					>
						{title}
					</HomeLink>
					<p className="flex flex-wrap gap-x-3 gap-y-0.5 text-label text-text-muted">
						<span>{formatDisplayText(t, row.label)}</span>
						<MomentWhen row={row} />
					</p>
				</div>
			</div>
			{details.length === 0 ? null : (
				<dl className="flex flex-wrap gap-x-4 gap-y-1 text-label">
					{details.map((detail) => (
						<div key={JSON.stringify(detail)} className="flex min-w-0 items-baseline gap-1.5">
							<dt className="shrink-0 text-text-muted">{formatDisplayText(t, detail.label)}</dt>
							<dd className="min-w-0 truncate font-medium text-text">{detail.value}</dd>
						</div>
					))}
				</dl>
			)}
			{photos.length === 0 ? null : <PhotoGallery ids={photos} />}
		</Card>
	);
}

function ContinueTile(props: { readonly compact: boolean; readonly item: JournalItem }) {
	const t = useT();
	const formatters = useFormatters();
	const { item } = props;
	const progress = item.progress === null ? null : Math.min(100, Math.max(0, item.progress));
	const percent = progress === null ? null : percentText(formatters, progress);
	return (
		<HomeLink
			href={`/e/${encodeURIComponent(item.entityId)}`}
			className={clsx(
				"group/tile grid gap-2 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
				props.compact ? "w-28" : "w-36",
			)}
		>
			<span className="relative block">
				<Art
					titled
					name={item.name}
					image={item.image}
					className="aspect-2/3 w-full rounded-lg shadow-card transition-transform duration-150 group-hover/tile:-translate-y-0.5 motion-reduce:transition-none motion-reduce:group-hover/tile:translate-y-0"
				/>
				{progress === null || percent === null ? null : (
					<ProgressBar
						max={100}
						track="art"
						tone="accent"
						value={progress}
						valueText={percent}
						className="absolute inset-x-2 bottom-2"
						label={t(kernelMessage("client.home.journal.progress"))}
					/>
				)}
			</span>
			<span className="grid gap-0.5">
				<span className="line-clamp-2 text-label font-medium break-words text-text group-hover/tile:underline">
					{item.name}
				</span>
				{percent === null ? null : (
					<span className="text-micro text-text-muted tabular-nums">{percent}</span>
				)}
			</span>
		</HomeLink>
	);
}
