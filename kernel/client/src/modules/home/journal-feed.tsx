import type {
	HistoryRow,
	Journal,
	JournalItem,
} from "@ryot-io/contract/modules/applications/history";
import type { AssetLocator, ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import { deviceTimeZone } from "@ryot-io/contract/schema/time-zone";
import { HttpUrl } from "@ryot-io/contract/schema/utils";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Formatters } from "@ryot-io/i18n/formatters";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { ManagedAssetProvider, useAssetUrl, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Card,
	Dialog,
	groupColors,
	groupColorVariable,
	ProgressBar,
	Shelf,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { Schema } from "effect";
import { type ReactNode, useId, useMemo, useState } from "react";

import {
	formatHistoryTime,
	formatHistoryWhen,
	historyDays,
	historyDetails,
	historyTitle,
	historyValue,
} from "#/modules/history/presentation";
import { useEdge } from "#/modules/shell/authenticated-shell-context";
import { HISTORY_HREF } from "#/modules/shell/destinations";
import { PhotoGallery, PhotoThumbnail } from "#/modules/trackers/photo-gallery";

import { HomeLink } from "./home-link";
import { Composer, JournalActions } from "./journal-actions";
import { readHiddenTitles, writeHiddenTitles } from "./journal-draft";
import { noteKeyQuery } from "./journal-service";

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
	[
		...journal.ongoing,
		...journal.recent,
		...journal.memories,
		...(journal.discover ?? []),
		...(journal.suggestions ?? []),
		...(journal.trending ?? []),
		...(journal.revisit ?? []),
		...(journal.saved ?? []),
		...(journal.upcoming ?? []),
	]
		.flatMap((row) => ("backdrop" in row ? [row.image, row.backdrop] : [row.image]))
		.filter(
			(image): image is ManagedAssetLocator =>
				image !== null && image !== undefined && image.type !== "remote",
		);

export function JournalFeed(props: {
	readonly log?: ReactNode;
	readonly journal: Journal;
	readonly phoneLog?: boolean;
	readonly readOnly?: boolean;
	readonly actions?: ReactNode;
	readonly welcome?: ReactNode;
	readonly explore?: ReactNode;
}) {
	const t = useT();
	const formatters = useFormatters();
	const { journal } = props;
	const assets = useMemo(() => journalAssets(journal), [journal]);
	const recentKeys = new Set(journal.recent.map((row) => row.key));
	const memories = journal.memories.filter((row) => !recentKeys.has(row.key));
	const [tab, setTab] = useState<"today" | "journal" | "discover">("today");
	const [confirmation, setConfirmation] = useState<string>();
	const [logging, setLogging] = useState(false);
	const [showUpcoming, setShowUpcoming] = useState(false);
	const upcoming = journal.upcoming ?? [];
	const storage = useRyotQuery(noteKeyQuery, undefined, { refreshOnMutation: false }).data;
	const [dismissed, setDismissed] = useState<readonly string[]>();
	const stored = useMemo(() => (storage ? readHiddenTitles(storage) : []), [storage]);
	const hidden = dismissed ?? stored;
	const hide = (id: string) => {
		const ids = [...hidden, id].slice(-200);
		setDismissed(ids);
		if (storage) {
			writeHiddenTitles(storage, ids);
		}
	};
	const rails = [
		{ items: journal.suggestions, title: t(kernelMessage("client.home.journal.suggestions")) },
		{ items: journal.trending, title: t(kernelMessage("client.home.journal.trending")) },
		{ items: journal.discover, title: t(kernelMessage("client.home.journal.releases")) },
	]
		.map((rail) => ({
			title: rail.title,
			items: rail.items?.filter((item) => !hidden.includes(item.entityId)) ?? [],
		}))
		.filter((rail) => rail.items.length);
	const revisit = journal.revisit ?? [];
	const saved = journal.saved ?? [];
	const ongoing = journal.ongoing;
	const first = ongoing.at(0);
	const lead = first?.action ? first : undefined;
	const feature = showUpcoming && upcoming.length ? upcoming.at(0) : (lead ?? upcoming.at(0));
	const today = tab === "today";
	const remaining = ongoing.filter((item) => item !== feature);
	const { compact } = useEdge();
	const exploring = tab === "discover";
	const date = journal.days?.at(-1)?.date;
	const sections = {
		today: t(kernelMessage("client.home.journal.today")),
		journal: t(kernelMessage("client.home.journal.journal")),
		discover: t(kernelMessage("client.home.journal.discover")),
	};
	const compose = props.actions !== undefined && !props.readOnly;
	const hasDiscovery = !!(
		rails.length ||
		revisit.length ||
		upcoming.length ||
		saved.length ||
		props.explore
	);
	if (
		props.actions === undefined &&
		!ongoing.length &&
		!journal.recent.length &&
		!memories.length &&
		!hasDiscovery
	) {
		return null;
	}
	return (
		<ManagedAssetProvider assets={assets}>
			<div className="@container grid min-w-0 grid-cols-1 gap-6">
				<div className="flex flex-wrap items-center gap-2">
					<div className="flex gap-1 rounded-pill bg-surface-2 p-1">
						{(["today", "journal", "discover"] as const).map((key) =>
							key === "discover" && !hasDiscovery && !exploring ? null : (
								<Button
									key={key}
									size="sm"
									aria-pressed={key === tab}
									onClick={() => setTab(key)}
									variant={key === tab ? "secondary" : "ghost"}
								>
									{sections[key]}
								</Button>
							),
						)}
					</div>
					{compose && props.log && !props.phoneLog ? (
						<Button size="sm" className="ms-auto order-2" onClick={() => setLogging(true)}>
							<AppIcon size="sm" name="plus" />
							{t(kernelMessage("client.home.journal.log"))}
						</Button>
					) : null}
					{logging ? (
						<Dialog
							onClose={() => setLogging(false)}
							placement={compact ? "sheet" : "center"}
							title={t(kernelMessage("client.home.journal.log"))}
							closeLabel={t(kernelMessage("common.action.close"))}
						>
							<div className="grid gap-4">{props.log}</div>
						</Dialog>
					) : null}
					{date ? (
						<time
							dateTime={date}
							className="order-3 w-full text-label font-medium text-text-muted @2xl:order-1 @2xl:w-auto"
						>
							{formatters
								.dateTime({ month: "long", day: "numeric", weekday: "long", timeZone: "UTC" })
								.format(Date.parse(date))}
						</time>
					) : null}
				</div>
				<div role="status" className="empty:hidden text-label text-success">
					{confirmation ? (
						<>
							<strong>{t(kernelMessage("client.home.journal.saved"))}</strong>{" "}
							<span>{confirmation}</span>
						</>
					) : null}
				</div>
				{today ? props.welcome : null}
				{today && feature ? (
					<div className="relative isolate grid min-h-60 content-end gap-3 overflow-hidden rounded-xl bg-black p-5 text-white @2xl:min-h-72 @2xl:content-center @2xl:p-8">
						<div className="absolute inset-0 -z-20">
							<Art
								name={feature.name}
								image={feature.backdrop ?? feature.image}
								className={clsx(
									"size-full object-center",
									!feature.backdrop && "@lg:scale-110 @lg:blur-xl",
								)}
							/>
						</div>
						<div className="absolute inset-0 -z-10 bg-linear-to-t from-black/95 via-black/75 to-black/35 @2xl:bg-linear-to-r @2xl:from-black/90 @2xl:via-black/60 @2xl:to-black/10" />
						<div className="grid items-center gap-3 @lg:grid-cols-[1fr_auto]">
							<div className="grid min-w-0 gap-3 @lg:col-start-1">
								<div className="flex items-center justify-between gap-3">
									<span className="text-label font-semibold">
										{feature === lead
											? t(kernelMessage("client.home.journal.continue"))
											: feature.date}
									</span>
									{lead && upcoming.length ? (
										<Button
											size="sm"
											variant="secondary"
											onClick={() => setShowUpcoming(feature === lead)}
										>
											{feature === lead
												? t(kernelMessage("client.home.journal.upcoming"))
												: t(kernelMessage("client.home.journal.continue"))}
										</Button>
									) : null}
								</div>
								<HomeLink
									href={itemHref(feature)}
									className="max-w-xl font-display text-title font-semibold text-balance break-words hover:underline @2xl:text-display"
								>
									{feature.name}
								</HomeLink>
								{feature.nextName ? <span>{feature.nextName}</span> : null}
							</div>
							<div className="grid min-w-0 gap-3 @lg:col-start-1">
								<Progress item={feature} />
								{feature === lead && !props.readOnly ? (
									<JournalActions
										primary
										item={feature}
										key={feature.entityId}
										onSaved={setConfirmation}
									/>
								) : null}
							</div>
							{!feature.backdrop && feature.image ? (
								<Art
									name={feature.name}
									image={feature.image}
									className="col-start-2 row-span-2 row-start-1 hidden max-h-56 max-w-60 rounded-lg shadow-card @lg:block"
								/>
							) : null}
						</div>
					</div>
				) : null}
				<div
					className={clsx(
						"grid min-w-0 grid-cols-1 items-start gap-6",
						today
							? "@3xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] @3xl:gap-8"
							: "mx-auto w-full max-w-3xl",
					)}
				>
					<div
						className={clsx(
							"contents",
							today && !props.welcome && "@3xl:grid @3xl:min-w-0 @3xl:gap-7",
						)}
					>
						{today && remaining.length ? (
							<ContinueRail
								items={remaining}
								onSaved={setConfirmation}
								readOnly={!!props.readOnly}
							/>
						) : null}
						{!exploring && journal.recent.length ? (
							<div className="order-2 min-w-0">
								<RecentMoments rows={journal.recent} />
							</div>
						) : null}
						{tab !== "journal"
							? (exploring ? rails : rails.slice(0, 1)).map(({ title, items }, index) => (
									<div key={title} className={clsx("min-w-0", index === 0 ? "order-5" : "order-7")}>
										<FeedSection title={title}>
											{() => (
												<Discover
													items={items}
													onHide={hide}
													onSaved={setConfirmation}
													readOnly={!!props.readOnly}
												/>
											)}
										</FeedSection>
									</div>
								))
							: null}
						{exploring && revisit.length ? (
							<div className="order-8 min-w-0">
								<FeedSection title={t(kernelMessage("client.home.journal.revisit"))}>
									{() => <Discover readOnly items={revisit} />}
								</FeedSection>
							</div>
						) : null}
						{exploring && props.explore ? (
							<div className="order-9 min-w-0">
								<FeedSection title={t(kernelMessage("client.home.journal.explore"))}>
									{() => props.explore}
								</FeedSection>
							</div>
						) : null}
						{exploring && saved.length ? (
							<div className="order-6 min-w-0">
								<FeedSection title={t(kernelMessage("client.home.journal.later"))}>
									{() => <Discover readOnly items={saved} />}
								</FeedSection>
							</div>
						) : null}
					</div>
					<div className={clsx("contents", today && "@3xl:grid @3xl:min-w-0 @3xl:gap-6")}>
						<div className={exploring ? "hidden" : "order-1 grid min-w-0 gap-4"}>
							{compose ? <Composer /> : null}
							{today && !props.welcome ? props.actions : null}
						</div>
						{today && journal.days?.length ? (
							<div className="order-3 min-w-0">
								<Week days={journal.days} totals={journal.totals ?? []} />
							</div>
						) : null}
						{tab !== "journal" && upcoming.some((item) => exploring || item !== feature) ? (
							<div className="order-4">
								<Upcoming
									items={exploring ? upcoming : upcoming.filter((item) => item !== feature)}
								/>
							</div>
						) : null}
						{!exploring && memories.length ? (
							<div className="order-7">
								<Memories rows={memories} />
							</div>
						) : null}
					</div>
					{today && props.welcome ? (
						<div className="order-first min-w-0 @3xl:col-start-1 @3xl:row-start-1">
							{props.actions}
						</div>
					) : null}
				</div>
			</div>
		</ManagedAssetProvider>
	);
}

const itemHref = (item: JournalItem) => `/e/${encodeURIComponent(item.entityId)}`;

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

function Upcoming({ items }: { readonly items: readonly JournalItem[] }) {
	const t = useT();
	const formatters = useFormatters();
	return (
		<FeedSection title={t(kernelMessage("client.home.journal.upcoming"))}>
			{(heading) => (
				<ul className="grid gap-3" aria-labelledby={heading}>
					{items.map((item) => (
						<li key={item.entityId}>
							<HomeLink href={itemHref(item)} className="flex items-center gap-3">
								<Art
									name={item.name}
									image={item.image}
									className="aspect-2/3 w-10 shrink-0 rounded-md"
								/>
								<span className="grid gap-1 text-body font-medium">
									{item.name}
									{item.date && Number.isFinite(Date.parse(item.date)) ? (
										<time dateTime={item.date} className="text-label text-text-muted">
											{formatters
												.dateTime({ timeZone: "UTC", dateStyle: "medium" })
												.format(Date.parse(item.date))}
										</time>
									) : null}
								</span>
							</HomeLink>
						</li>
					))}
				</ul>
			)}
		</FeedSection>
	);
}

function Discover({
	items,
	onHide,
	onSaved,
	readOnly,
}: {
	readonly readOnly: boolean;
	readonly items: readonly JournalItem[];
	readonly onHide?: (id: string) => void;
	readonly onSaved?: undefined | ((title: string) => void);
}) {
	const edge = useEdge();
	const t = useT();
	return (
		<Shelf
			className="min-w-0"
			compact={edge.compact}
			label={t(kernelMessage("client.home.journal.discover"))}
		>
			{items.map((item) => (
				<div key={item.entityId} className="grid w-36 content-start gap-2">
					<HomeLink
						href={itemHref(item)}
						aria-label={item.name}
						className="grid gap-2 text-label font-medium"
					>
						<Art
							titled
							name={item.name}
							image={item.image}
							className="aspect-2/3 w-full rounded-lg"
						/>
						<span className="line-clamp-2 min-h-10">
							{!safeImage(item.image) && item.category
								? formatDisplayText(t, item.category)
								: item.name}
						</span>
					</HomeLink>
					{readOnly ? null : (
						<JournalActions discover item={item} onHide={onHide} onSaved={onSaved} />
					)}
				</div>
			))}
		</Shelf>
	);
}

function Week({
	days,
	totals,
}: {
	readonly days: NonNullable<Journal["days"]>;
	readonly totals: NonNullable<Journal["totals"]>;
}) {
	const t = useT();
	const formatters = useFormatters();
	const active = days.filter((day) => day.count > 0).length;
	if (!active) {
		return null;
	}
	return (
		<FeedSection title={t(kernelMessage("client.home.journal.week"))}>
			{(heading) => (
				<dl
					aria-labelledby={heading}
					className="grid grid-cols-2 gap-4 rounded-xl border border-border-card bg-surface p-4"
				>
					{[
						{ count: active, label: t(kernelMessage("client.home.journal.active-days")) },
						...totals.slice(0, 5),
					].map(({ label, count }, index) => (
						<div key={JSON.stringify(label)} className="flex min-w-0 flex-col-reverse gap-1">
							<dt className="text-label text-text-muted">{formatDisplayText(t, label)}</dt>
							<dd
								className={clsx(
									"text-title font-semibold tabular-nums",
									index === 0 && "text-accent-text",
								)}
							>
								{formatters.number().format(count)}
							</dd>
						</div>
					))}
				</dl>
			)}
		</FeedSection>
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

function Memories(props: { readonly rows: readonly HistoryRow[] }) {
	const t = useT();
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
				<h2 id={headingId} className="text-body font-semibold text-text">
					{props.title}
				</h2>
				{props.action}
			</div>
			{props.children(headingId)}
		</section>
	);
}

function Progress({ item }: { readonly item: JournalItem }) {
	const t = useT();
	const formatters = useFormatters();
	if (item.progress === null) {
		return null;
	}
	const value = Math.max(0, Math.min(100, item.progress));
	const percent = percentText(formatters, value);
	return (
		<span className="flex w-full max-w-xs items-center gap-3 text-label tabular-nums">
			<ProgressBar
				max={100}
				value={value}
				tone="accent"
				className="flex-1"
				valueText={percent}
				label={t(kernelMessage("client.home.journal.progress"))}
			/>
			{percent}
		</span>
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

function RecentMoments(props: { readonly rows: readonly HistoryRow[] }) {
	const formatters = useFormatters();
	const t = useT();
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
				<ul aria-labelledby={headingId} className="grid min-w-0 gap-4">
					{historyDays(props.rows, deviceTimeZone()).map(({ day, rows }) => (
						<li key={rows[0].key} className="grid min-w-0 gap-2">
							{day ? (
								<time dateTime={day} className="text-label font-medium text-text-muted">
									{formatters
										.dateTime({ timeZone: "UTC", dateStyle: "long" })
										.format(Date.parse(day))}
								</time>
							) : null}
							{rows.map((row) => (
								<Moment row={row} key={row.key} />
							))}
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
	const title = historyTitle(t, row);
	const formatters = useFormatters();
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
				{historyDetails(row)
					.slice(0, 2)
					.map((detail) => (
						<span key={JSON.stringify(detail)} className="line-clamp-2 text-label">
							{formatDisplayText(t, detail.label)} {historyValue(t, formatters, detail)}{" "}
							{detail.unit}
						</span>
					))}
			</div>
		</Card>
	);
}

function ContinueRail({
	items,
	onSaved,
	readOnly,
}: {
	readonly readOnly: boolean;
	readonly items: readonly JournalItem[];
	readonly onSaved?: undefined | ((title: string) => void);
}) {
	const t = useT();
	const [all, setAll] = useState(false);
	return (
		<FeedSection
			title={t(kernelMessage("client.home.journal.continue"))}
			action={
				items.length > 2 ? (
					<Button size="sm" variant="ghost" onClick={() => setAll(!all)}>
						{all
							? t(kernelMessage("client.home.journal.less"))
							: t(kernelMessage("client.home.journal.all"))}
					</Button>
				) : null
			}
		>
			{(heading) => (
				<ul className="grid gap-4" aria-labelledby={heading}>
					{(all ? items : items.slice(0, 2)).map((item) => (
						<li key={item.entityId} className="flex flex-wrap items-center justify-between gap-3">
							<HomeLink href={itemHref(item)} className="flex min-w-40 flex-1 items-center gap-3">
								<Art
									titled
									name={item.name}
									image={item.image}
									className="aspect-2/3 w-16 shrink-0 rounded-md shadow-card"
								/>
								<span className="grid flex-1 gap-1 text-body font-medium">
									{item.name}
									{item.nextName ? (
										<span className="text-label text-text-muted">{item.nextName}</span>
									) : null}
									<Progress item={item} />
								</span>
							</HomeLink>
							{readOnly ? null : <JournalActions item={item} onSaved={onSaved} />}
						</li>
					))}
				</ul>
			)}
		</FeedSection>
	);
}

function Moment(props: { readonly row: HistoryRow }) {
	const formatters = useFormatters();
	const t = useT();
	const { row } = props;
	const title = historyTitle(t, row);
	const details = historyDetails(row).slice(0, MAX_DETAILS);
	const photos = row.photoIds ?? [];
	return (
		<div className="grid min-w-0 content-start gap-2 border-b border-border py-3">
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
						{formatHistoryTime(formatters, row)}
					</p>
				</div>
			</div>
			{details.length === 0 ? null : (
				<dl className="flex flex-wrap gap-x-4 gap-y-1 text-label">
					{details.map((detail) => (
						<div key={JSON.stringify(detail)} className="flex min-w-0 items-baseline gap-1.5">
							<dt className="shrink-0 text-text-muted">{formatDisplayText(t, detail.label)}</dt>
							<dd className="min-w-0 whitespace-pre-wrap break-words font-medium text-text">
								{historyValue(t, formatters, detail)}
								{detail.unit ? <> {detail.unit}</> : null}
							</dd>
						</div>
					))}
				</dl>
			)}
			{photos.length === 0 ? null : <PhotoGallery ids={photos} />}
		</div>
	);
}
