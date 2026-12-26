import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { PluginUserPreferences } from "@ryot-io/plugin-client-sdk";
import { ViewFiltersSheet } from "@ryot-io/plugin-client-sdk/filters";
import {
	PluginLink,
	usePageContext,
	usePluginLocation,
	useRyotViewport,
} from "@ryot-io/plugin-client-sdk/plugin";
import {
	createRyotQuery,
	type Formatters,
	ManagedAssetProvider,
	PreferencesGate,
	type Text,
	useAssetUrl,
	useFormatters,
	useRyot,
	useRyotQuery,
	useRyotSchedule,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import { Effect, Result } from "@ryot-io/plugin-kit/effect";
import {
	compareCodeUnits,
	localDateOf,
	startOfLocalDay,
	type TimeZone,
} from "@ryot-io/plugin-kit/schema";
import {
	Button,
	ChipButton,
	EmptyState,
	type GroupColor,
	groupColors,
	groupColorVariable,
	IconButton,
	RowGroup,
	ScreenBarButton,
	SegmentedControl,
	StatusMessage,
	SwitchRow,
	useValueChange,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { EntityArtWell } from "@ryot-io/plugin-ui-sdk/sync";
import {
	type CalendarOccurrence,
	calendarOccurrencesPageRecipe,
	type CalendarSource,
	calendarSourcesRecipe,
	type CalendarWindow,
	calendarWindowArguments,
} from "@ryot-io/ryotql-recipes/calendar";
import clsx from "clsx";
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";

export const MAX_SOURCE_OCCURRENCES = 1000;

const MONTH_CELL_ITEMS = 3;

type Layout = "month" | "agenda";

type Source = CalendarSource & { readonly label: string; readonly pluginLabel: null | string };

type SourceFeedData = {
	readonly truncated: boolean;
	readonly items: readonly CalendarOccurrence[];
};

type FeedState = {
	readonly failed: boolean;
	readonly pending: boolean;
	readonly windowKey: string;
	readonly retry: () => void;
	readonly truncated: boolean;
	readonly items: readonly CalendarOccurrence[];
};

type Entry = {
	readonly key: string;
	readonly day: string;
	readonly done: boolean;
	readonly source: Source;
	readonly opensId: string;
	readonly color: GroupColor;
	readonly caption: null | string;
	readonly occurrence: CalendarOccurrence;
};

const utcDay = (date: Date) => date.toISOString().slice(0, 10);

const utcDate = (year: number, month: number, day: number) => new Date(Date.UTC(year, month, day));

const parseMonth = (value: null | string) =>
	value !== null && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? value : undefined;

const monthParts = (month: string) => {
	const [year = 1970, index = 1] = month.split("-").map(Number);
	return { year, index };
};

const shiftMonth = (month: string, delta: number) => {
	const { year, index } = monthParts(month);
	return utcDay(utcDate(year, index - 1 + delta, 1)).slice(0, 7);
};

const dayDate = (day: string) => {
	const [year = 1970, index = 1, date = 1] = day.split("-").map(Number);
	return utcDate(year, index - 1, date);
};

const calendarWindow = (month: string, timeZone: TimeZone): CalendarWindow => {
	const { year, index } = monthParts(month);
	return {
		month,
		localStart: startOfLocalDay(`${month}-01`, timeZone),
		localEnd: startOfLocalDay(utcDay(utcDate(year, index, 1)), timeZone),
	};
};

const occurrenceDay = (occurrence: CalendarOccurrence, timeZone: TimeZone) =>
	occurrence.precision === "date"
		? occurrence.startAt.slice(0, 10)
		: localDateOf(occurrence.startAt, timeZone);

const useCalendarLabels = (timeZone: TimeZone) => {
	const formatters = useFormatters();
	const date = (options: Intl.DateTimeFormatOptions) =>
		formatters.dateTime({ ...options, timeZone: "UTC" });
	return {
		weekday: (value: Date, weekday: "long" | "short") => date({ weekday }).format(value),
		day: (day: string) =>
			date({ month: "long", day: "numeric", weekday: "long" }).format(dayDate(day)),
		month: (month: string) => {
			const { year, index } = monthParts(month);
			return date({ month: "long", year: "numeric" }).format(utcDate(year, index - 1, 1));
		},
		time: (occurrence: CalendarOccurrence) =>
			occurrence.precision === "date"
				? ""
				: formatters
						.dateTime({ timeZone, hour: "numeric", minute: "2-digit" })
						.format(new Date(occurrence.startAt)),
	};
};

const compareEntries = (compareText: Formatters["compareText"]) => (left: Entry, right: Entry) =>
	(left.occurrence.precision === "date" ? 0 : 1) -
		(right.occurrence.precision === "date" ? 0 : 1) ||
	compareCodeUnits(left.occurrence.startAt, right.occurrence.startAt) ||
	compareText(left.source.label, right.source.label) ||
	compareText(left.occurrence.subject.name, right.occurrence.subject.name) ||
	compareCodeUnits(left.caption ?? "", right.caption ?? "");

const joinGroup = (
	key: string,
	group: readonly [Entry, ...Entry[]],
	t: ReturnType<typeof useT>,
): Entry => {
	const [first] = group;
	const { together } = first.source;
	return group.length === 1 || together === null
		? first
		: {
				...first,
				key,
				opensId: first.occurrence.subject.id,
				done: group.every(({ done }) => done),
				caption: t({ ...together.text, params: { count: group.length } }),
			};
};

/** Joins the occurrences one subject has in a day into one row, where the source can count them. */
const joinSubjects = (entries: readonly Entry[], t: ReturnType<typeof useT>): readonly Entry[] => {
	const groups = new Map<string, readonly [Entry, ...Entry[]]>();
	for (const entry of entries) {
		const { source, occurrence } = entry;
		const key =
			source.together === null
				? entry.key
				: JSON.stringify([source.sourceKey, entry.day, occurrence.subject.id]);
		const [first, ...rest] = groups.get(key) ?? [entry];
		groups.set(key, first === entry ? [entry] : [first, ...rest, entry]);
	}
	return [...groups].map(([key, group]) => joinGroup(key, group, t));
};

const sourcesQuery = createRyotQuery(({ client }) => client.data.query(calendarSourcesRecipe, {}), {
	cancelOnUnmount: true,
});

type CalendarLabels = ReturnType<typeof useCalendarLabels>;

/** The day the agenda moves to once it has loaded, or the next one with something on it. */
type Arrival = { readonly day: string; readonly focus: boolean };

export default function CalendarPage() {
	return (
		<PreferencesGate>{(preferences) => <Calendar preferences={preferences} />}</PreferencesGate>
	);
}

function Notices({ children }: { readonly children: ReactNode }) {
	return <div className="mb-4 grid gap-2">{children}</div>;
}

function DoneMark() {
	const t = useT();
	return (
		<span
			role="img"
			className="inline-flex shrink-0 text-success"
			aria-label={t(kernelMessage("common.action.done"))}
		>
			<AppIcon name="circle-check" />
		</span>
	);
}

function SourceDot({
	color,
	size = "size-2",
}: {
	readonly size?: string;
	readonly color: GroupColor;
}) {
	return (
		<span
			aria-hidden="true"
			className={clsx(size, "shrink-0 rounded-pill")}
			style={{ background: groupColorVariable(color) }}
		/>
	);
}

function OccurrenceArt({ size, entry }: { readonly entry: Entry; readonly size: "sm" | "md" }) {
	const url = useAssetUrl(entry.occurrence.art ?? undefined);
	const box = size === "md" ? "h-14 w-14" : "h-12 w-12";
	if (entry.occurrence.art !== null) {
		return (
			<EntityArtWell
				url={url}
				state="ready"
				className={clsx(box, "shrink-0 rounded-md")}
				monogram={entry.occurrence.subject.name.slice(0, 1).toUpperCase()}
			/>
		);
	}
	return (
		<div
			data-testid="calendar-icon-tile"
			className={clsx(box, "grid shrink-0 place-items-center rounded-md")}
			style={{
				color: groupColorVariable(entry.color),
				background: groupColorVariable(entry.color, { soft: true }),
			}}
		>
			<AppIcon name={entry.source.icon} size={size === "md" ? "xl" : "lg"} />
		</div>
	);
}

function SourcesSheet({
	sources,
	pending,
	onClose,
	onToggle,
	triggerRef,
}: {
	readonly onClose: () => void;
	readonly sources: readonly Source[];
	readonly pending: ReadonlySet<string>;
	readonly onToggle: (source: Source) => void;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const t = useT();
	const groups = new Map<string, Source[]>();
	for (const source of sources) {
		const group = source.pluginLabel ?? "";
		groups.set(group, [...(groups.get(group) ?? []), source]);
	}
	return (
		<ViewFiltersSheet
			compact
			onClose={onClose}
			triggerRef={triggerRef}
			title={t(kernelMessage("renderer.calendar.sources"))}
		>
			<p className="mt-2 text-label text-text-muted">
				{t(kernelMessage("renderer.calendar.sources-hint"))}
			</p>
			{[...groups].map(([group, items]) => (
				<div key={group} className="mt-4 grid gap-1">
					<h3 className="px-0.5 text-label font-medium text-text-muted">{group}</h3>
					<RowGroup>
						{items.map((source) => (
							<SwitchRow
								title={source.label}
								key={source.sourceKey}
								checked={!source.isHidden}
								onChange={() => onToggle(source)}
								disabled={pending.has(source.sourceKey)}
							/>
						))}
					</RowGroup>
				</div>
			))}
		</ViewFiltersSheet>
	);
}

function AgendaRow({
	past,
	entry,
	labels,
	compact,
}: {
	readonly entry: Entry;
	readonly past: boolean;
	readonly compact: boolean;
	readonly labels: CalendarLabels;
}) {
	const { occurrence } = entry;
	return (
		<li className="border-t border-border first:border-t-0">
			<PluginLink
				data-past={past ? "" : undefined}
				to={{ kind: "entity", entityId: entry.opensId }}
				className={clsx(
					"flex min-h-11 items-center gap-3.5 px-3.5 py-2.5 text-text hover:bg-hover",
					past && "opacity-70",
				)}
			>
				<OccurrenceArt entry={entry} size={compact ? "sm" : "md"} />
				<span className="grid min-w-0 flex-1 gap-0.5">
					<span className="flex min-w-0 items-center gap-1.5">
						<span className="truncate text-body font-semibold">{occurrence.subject.name}</span>
						{entry.done && <DoneMark />}
					</span>
					{(compact || entry.caption !== null) && (
						<span className="flex min-w-0 items-center gap-1.5 text-label text-text-muted">
							{compact && <SourceDot color={entry.color} />}
							<span className="truncate">{entry.caption ?? entry.source.label}</span>
						</span>
					)}
				</span>
				{!compact && (
					<span className="flex shrink-0 items-center gap-1.5 text-label text-text-muted">
						<SourceDot color={entry.color} />
						{entry.source.label}
					</span>
				)}
				<time
					data-testid="calendar-time"
					dateTime={occurrence.startAt}
					className="w-16 shrink-0 text-right text-label tabular-nums"
				>
					{labels.time(occurrence)}
				</time>
			</PluginLink>
		</li>
	);
}

function SourceChips({
	counts,
	colors,
	sources,
	pending,
	onToggle,
}: {
	readonly sources: readonly Source[];
	readonly pending: ReadonlySet<string>;
	readonly onToggle: (source: Source) => void;
	readonly counts: ReadonlyMap<string, number>;
	readonly colors: ReadonlyMap<string, GroupColor>;
}) {
	const t = useT();
	const hidden = sources.filter(({ isHidden }) => isHidden).length;
	return (
		<section className="mb-5 grid gap-2" aria-label={t(kernelMessage("renderer.calendar.sources"))}>
			<div className="flex flex-wrap gap-2">
				{sources.map((source) => {
					const color = colors.get(source.sourceKey) ?? "blue";
					return (
						<ChipButton
							key={source.sourceKey}
							pressed={!source.isHidden}
							onClick={() => onToggle(source)}
							disabled={pending.has(source.sourceKey)}
							icon={
								<span
									className="size-2.5 rounded-pill border-2"
									style={{
										borderColor: groupColorVariable(color),
										background: source.isHidden ? "transparent" : groupColorVariable(color),
									}}
								/>
							}
						>
							{source.label}
							{source.pluginLabel === null ? null : (
								<span className="text-text-muted">{source.pluginLabel}</span>
							)}
							<span className="tabular-nums">
								{source.isHidden ? "–" : counts.get(source.sourceKey)}
							</span>
						</ChipButton>
					);
				})}
			</div>
			{hidden > 0 && (
				<p className="text-label text-text-muted">
					{t(kernelMessage("renderer.calendar.sources-summary", { hidden }))}
				</p>
			)}
		</section>
	);
}

function SourceFeed({
	source,
	window,
	onState,
}: {
	readonly source: Source;
	readonly window: CalendarWindow;
	readonly onState: (sourceKey: string, state: FeedState | undefined) => void;
}) {
	const [query] = useState(() =>
		createRyotQuery<CalendarWindow, SourceFeedData, Error>(
			({ input, client }) =>
				Effect.gen(function* () {
					const items: CalendarOccurrence[] = [];
					let after: string | undefined;
					for (;;) {
						const recipe = calendarOccurrencesPageRecipe({ source });
						if (Result.isFailure(recipe)) {
							return yield* Effect.fail(recipe.failure);
						}
						const page = yield* client.data.query(
							recipe.success,
							calendarWindowArguments(source, input),
							{ pages: { calendarOccurrences: after === undefined ? {} : { after } } },
						);
						items.push(...page.items);
						const next = page.pageInfo.hasMore ? page.pageInfo.nextCursor : null;
						if (next === null) {
							return { items, truncated: false };
						}
						if (items.length >= MAX_SOURCE_OCCURRENCES) {
							return { truncated: true, items: items.slice(0, MAX_SOURCE_OCCURRENCES) };
						}
						after = next;
					}
				}),
			{ cancelOnUnmount: true },
		),
	);
	const windowKey = JSON.stringify(window);
	const result = useRyotQuery(query, window);
	const { data, refetch, isError, isPending } = result;
	useEffect(() => {
		onState(source.sourceKey, {
			windowKey,
			retry: refetch,
			failed: isError,
			pending: isPending,
			items: data?.items ?? [],
			truncated: data?.truncated ?? false,
		});
	}, [data, isError, isPending, onState, refetch, source.sourceKey, windowKey]);
	useEffect(() => () => onState(source.sourceKey, undefined), [onState, source.sourceKey]);
	return null;
}

function Agenda({
	days,
	today,
	labels,
	compact,
	settled,
	arrival,
	onArrived,
	emptyLabel,
}: {
	readonly today: string;
	readonly compact: boolean;
	readonly emptyLabel: Text;
	readonly settled: boolean;
	readonly onArrived: () => void;
	readonly labels: CalendarLabels;
	readonly arrival: Arrival | undefined;
	readonly days: readonly (readonly [string, readonly Entry[]])[];
}) {
	const t = useT();
	const headings = useRef(new Map<string, HTMLElement>());
	const target =
		arrival === undefined ? undefined : (days.find(([day]) => day >= arrival.day) ?? days.at(-1));
	const targetDay = target?.[0];
	const leads = targetDay === days[0]?.[0];
	useEffect(() => {
		if (arrival === undefined || targetDay === undefined || !settled) {
			return;
		}
		const heading = headings.current.get(targetDay);
		if (arrival.focus) {
			heading?.focus({ preventScroll: true });
		}
		if (arrival.focus || !leads) {
			heading?.scrollIntoView({ block: "start" });
		}
		onArrived();
	}, [arrival, leads, onArrived, settled, targetDay]);
	// An early partial list would move under the reader once the rest arrived.
	if (!settled && (days.length === 0 || arrival !== undefined)) {
		return (
			<StatusMessage tone="pending">{t(kernelMessage("renderer.calendar.loading"))}</StatusMessage>
		);
	}
	if (days.length === 0) {
		return <EmptyState title={emptyLabel} />;
	}
	return (
		<div className="grid gap-1.5">
			{days.map(([day, entries]) => {
				const date = dayDate(day);
				const past = day < today;
				return (
					<section
						key={day}
						data-day={day}
						aria-label={labels.day(day)}
						className={clsx(
							"grid gap-2 border-t border-border py-3.5",
							!compact && "grid-cols-[96px_minmax(0,1fr)] gap-4",
						)}
					>
						<h2
							tabIndex={-1}
							className="flex scroll-mt-20 items-start gap-2.5 outline-none"
							ref={(element) => {
								if (element === null) {
									headings.current.delete(day);
								} else {
									headings.current.set(day, element);
								}
							}}
						>
							<span
								className={clsx(
									"font-display leading-none",
									compact ? "text-metric" : "text-title",
									past ? "text-text-muted" : "text-text",
								)}
							>
								{date.getUTCDate()}
							</span>
							<span className="grid gap-1 pt-0.5">
								<span className="text-label text-text-muted">
									{labels.weekday(date, compact ? "long" : "short")}
								</span>
								{day === today && (
									<span className="text-label font-semibold text-brand-text">
										{t(kernelMessage("renderer.calendar.today"))}
									</span>
								)}
							</span>
						</h2>
						<ul className="overflow-hidden rounded-lg border border-border-card bg-surface">
							{entries.map((entry) => (
								<AgendaRow
									past={past}
									entry={entry}
									labels={labels}
									key={entry.key}
									compact={compact}
								/>
							))}
						</ul>
					</section>
				);
			})}
		</div>
	);
}

function MonthGrid({
	month,
	today,
	byDay,
	labels,
	compact,
	weekStart,
	onShowDay,
}: {
	readonly month: string;
	readonly today: string;
	readonly compact: boolean;
	readonly labels: CalendarLabels;
	readonly onShowDay: (day: string) => void;
	readonly byDay: ReadonlyMap<string, readonly Entry[]>;
	readonly weekStart: PluginUserPreferences["weekStart"];
}) {
	const t = useT();
	const weekdayHeaders = Array.from({ length: 7 }, (_, offset) =>
		labels.weekday(utcDate(2024, 0, 7 + weekStart + offset), "short"),
	);
	const { year, index } = monthParts(month);
	const offset = (utcDate(year, index - 1, 1).getUTCDay() - weekStart + 7) % 7;
	const length = utcDate(year, index, 0).getUTCDate();
	const weeks = Array.from({ length: Math.ceil((offset + length) / 7) }, (_row, week) =>
		Array.from({ length: 7 }, (_cell, weekday) =>
			utcDate(year, index - 1, 1 - offset + week * 7 + weekday),
		),
	);
	const dayNumber = (date: Date, day: string, inMonth: boolean) => (
		<span
			className={clsx(
				"grid h-6 min-w-6 place-items-center self-start rounded-pill px-1 text-label",
				day === today && "bg-brand font-semibold text-bg",
				day !== today && (inMonth ? "text-text" : "text-text-muted"),
			)}
		>
			{date.getUTCDate()}
		</span>
	);
	return (
		<div className={clsx(!compact && "overflow-x-auto")}>
			<div
				role="grid"
				aria-label={labels.month(month)}
				className={clsx(
					"overflow-hidden rounded-lg border border-border bg-surface",
					!compact && "min-w-[760px]",
				)}
			>
				<div role="row" className="grid grid-cols-7 border-b border-border">
					{weekdayHeaders.map((label) => (
						<div
							key={label}
							role="columnheader"
							className={clsx(
								"py-2 text-label font-medium text-text-muted",
								compact ? "px-1 text-center" : "px-2.5",
							)}
						>
							{label}
						</div>
					))}
				</div>
				{weeks.map((dates) => (
					<div
						role="row"
						key={utcDay(dates[0] ?? utcDate(year, index - 1, 1))}
						className="grid grid-cols-7 border-b border-border last:border-b-0"
					>
						{dates.map((date) => {
							const day = utcDay(date);
							const inMonth = date.getUTCMonth() === index - 1;
							const entries = inMonth ? (byDay.get(day) ?? []) : [];
							const hidden = entries.length - MONTH_CELL_ITEMS;
							const visible = entries.slice(0, MONTH_CELL_ITEMS);
							if (compact) {
								return (
									<div
										key={day}
										data-day={day}
										role="gridcell"
										className={clsx(
											"min-w-0 border-r border-border last:border-r-0",
											!inMonth && "bg-surface-2",
										)}
									>
										{inMonth ? (
											<button
												type="button"
												onClick={() => onShowDay(day)}
												className={clsx(
													"flex min-h-14 w-full flex-col items-center gap-1 py-1.5 hover:bg-hover",
													day < today && "opacity-70",
												)}
												aria-label={t(
													kernelMessage("renderer.calendar.day-items", {
														day: labels.day(day),
														count: entries.length,
													}),
												)}
											>
												{dayNumber(date, day, inMonth)}
												<span aria-hidden="true" className="flex items-center gap-0.5">
													{visible.map((entry) => (
														<SourceDot key={entry.key} size="size-1.5" color={entry.color} />
													))}
												</span>
												{hidden > 0 && (
													<span
														aria-hidden="true"
														className="text-micro leading-none text-text-muted"
													>
														{t(kernelMessage("renderer.calendar.more-count", { count: hidden }))}
													</span>
												)}
											</button>
										) : (
											<div className="flex min-h-14 justify-center py-1.5">
												{dayNumber(date, day, inMonth)}
											</div>
										)}
									</div>
								);
							}
							return (
								<div
									key={day}
									data-day={day}
									role="gridcell"
									className={clsx(
										"flex min-h-33 flex-col gap-0.5 border-r border-border p-1.5 last:border-r-0",
										!inMonth && "bg-surface-2",
									)}
								>
									{dayNumber(date, day, inMonth)}
									{visible.map((entry) => (
										<PluginLink
											key={entry.key}
											to={{ kind: "entity", entityId: entry.opensId }}
											className={clsx(
												"flex min-w-0 items-center gap-1.5 rounded-sm px-1 py-0.5 text-label text-text hover:bg-hover",
												day < today && "opacity-70",
											)}
											title={
												entry.caption === null
													? entry.occurrence.subject.name
													: t(
															kernelMessage("renderer.calendar.entry-caption", {
																caption: entry.caption,
																name: entry.occurrence.subject.name,
															}),
														)
											}
										>
											<SourceDot size="size-1.5" color={entry.color} />
											{/* Details that don't fit wrap onto a second line, which is cut off. */}
											<span className="flex h-lh min-w-0 flex-1 flex-wrap gap-x-1.5 overflow-hidden">
												<span className="max-w-full truncate">{entry.occurrence.subject.name}</span>
												{entry.occurrence.precision === "instant" && (
													<span className="whitespace-nowrap text-text-muted tabular-nums">
														{labels.time(entry.occurrence)}
													</span>
												)}
												{entry.caption !== null && (
													<span className="whitespace-nowrap text-text-muted">{entry.caption}</span>
												)}
											</span>
										</PluginLink>
									))}
									{hidden > 0 && (
										<Button
											size="sm"
											variant="ghost"
											className="self-start"
											onClick={() => onShowDay(day)}
										>
											{t(kernelMessage("renderer.calendar.more", { count: hidden }))}
										</Button>
									)}
								</div>
							);
						})}
					</div>
				))}
			</div>
		</div>
	);
}

function Calendar({
	preferences: { timeZone, weekStart },
}: {
	readonly preferences: PluginUserPreferences;
}) {
	const ryot = useRyot();
	const page = usePageContext();
	const schedule = useRyotSchedule();
	const location = usePluginLocation();
	const { compact, safeAreaBottom } = useRyotViewport();
	const t = useT();
	const formatters = useFormatters();
	const labels = useCalendarLabels(timeZone);
	const name = page.view ? page.view.name : kernelMessage("definition.saved-view.calendar");
	const icon = page.view?.icon ?? "calendar";
	const now = new Date(schedule.now());
	const today = localDateOf(now, timeZone);
	const currentMonth = today.slice(0, 7);
	const params = new URLSearchParams(location.search);
	const requested = {
		month: parseMonth(params.get("month")) ?? currentMonth,
		layout: params.get("layout") === "month" ? ("month" as const) : ("agenda" as const),
	};
	const [view, setView] = useState(requested);
	useValueChange(`${requested.month}|${requested.layout}`, () => setView(requested));
	const [arrival, setArrival] = useState<Arrival | undefined>(() =>
		requested.month === currentMonth ? { day: today, focus: false } : undefined,
	);
	const clearArrival = useCallback(() => setArrival(undefined), []);
	const [sheetOpen, setSheetOpen] = useState(false);
	const sheetTrigger = useRef<HTMLButtonElement>(null);
	const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
	const [toggleFailure, setToggleFailure] = useState<string>();
	const [feeds, setFeeds] = useState<ReadonlyMap<string, FeedState>>(new Map());
	const reportFeed = useCallback((sourceKey: string, state: FeedState | undefined) => {
		setFeeds((current) => {
			const next = new Map(current);
			if (state === undefined) {
				next.delete(sourceKey);
			} else {
				next.set(sourceKey, state);
			}
			return next;
		});
	}, []);
	const sourcesResult = useRyotQuery(sourcesQuery);
	const sources = (sourcesResult.data ?? [])
		.map((source): Source =>
			Object.assign({}, source, {
				label: t(source.name),
				pluginLabel: source.pluginName === null ? null : t(source.pluginName),
			}),
		)
		.sort(
			(left, right) =>
				formatters.compareText(left.pluginLabel ?? "", right.pluginLabel ?? "") ||
				formatters.compareText(left.label, right.label) ||
				compareCodeUnits(left.sourceKey, right.sourceKey),
		);
	const colors = new Map(
		sources.map((source, position) => [
			source.sourceKey,
			groupColors[position % groupColors.length] ?? "blue",
		]),
	);
	const visible = sources.filter(({ isHidden }) => !isHidden);
	const window = calendarWindow(view.month, timeZone);
	const windowKey = JSON.stringify(window);
	const entries: Entry[] = visible.flatMap((source) => {
		const feed = feeds.get(source.sourceKey);
		if (feed?.windowKey !== windowKey) {
			return [];
		}
		const seen = new Map<string, number>();
		return feed.items.flatMap((occurrence) => {
			const day = occurrenceDay(occurrence, timeZone);
			if (!day.startsWith(`${view.month}-`)) {
				return [];
			}
			const repeat = seen.get(occurrence.key) ?? 0;
			seen.set(occurrence.key, repeat + 1);
			return [
				{
					day,
					source,
					occurrence,
					done: occurrence.done,
					opensId: occurrence.opensId,
					color: colors.get(source.sourceKey) ?? "blue",
					key: JSON.stringify([source.sourceKey, occurrence.key, repeat]),
					caption: occurrence.caption === null ? null : t(occurrence.caption),
				},
			];
		});
	});
	entries.sort(
		(left, right) =>
			compareCodeUnits(left.day, right.day) || compareEntries(formatters.compareText)(left, right),
	);
	const byDay = new Map<string, Entry[]>();
	for (const entry of joinSubjects(entries, t)) {
		byDay.set(entry.day, [...(byDay.get(entry.day) ?? []), entry]);
	}
	const visibleFeeds = visible.map((source) => ({ source, feed: feeds.get(source.sourceKey) }));
	/** A source gets a count only once its month has loaded. */
	const counts = new Map(
		visibleFeeds.flatMap(({ feed, source }): [string, number][] =>
			feed?.windowKey === windowKey && !feed.pending && !feed.failed ? [[source.sourceKey, 0]] : [],
		),
	);
	for (const entry of entries) {
		counts.set(entry.source.sourceKey, (counts.get(entry.source.sourceKey) ?? 0) + 1);
	}
	const loading =
		sourcesResult.isPending ||
		visibleFeeds.some(
			({ feed }) => feed === undefined || feed.windowKey !== windowKey || feed.pending,
		);
	const failed = visibleFeeds.filter(({ feed }) => feed?.windowKey === windowKey && feed.failed);
	const truncated = visibleFeeds.filter(
		({ feed }) => feed?.windowKey === windowKey && feed.truncated,
	);
	const hiddenCount = sources.length - visible.length;
	const assets = entries.flatMap(({ occurrence }) =>
		occurrence.art !== null && occurrence.art.type !== "remote" ? [occurrence.art] : [],
	);

	const navigate = (next: { readonly month?: string; readonly layout?: Layout }) => {
		const target = { ...view, ...next };
		if (target.month !== view.month) {
			setArrival(undefined);
		}
		setView(target);
		ryot.navigation.pageSearch.replace({
			month: target.month,
			layout: target.layout === "month" ? "month" : null,
		});
	};
	const showDay = (day: string) => {
		setArrival({ day, focus: true });
		navigate({ layout: "agenda" });
	};
	const toggle = (source: Source) => {
		setToggleFailure(undefined);
		setPending((current) => new Set(current).add(source.sourceKey));
		schedule.run(
			ryot.calendarSources
				.setVisibility({ slug: source.slug, pluginId: source.pluginId, isHidden: !source.isHidden })
				.pipe(Effect.catch(() => Effect.sync(() => setToggleFailure(source.label)))),
			() =>
				setPending((current) => {
					const next = new Set(current);
					next.delete(source.sourceKey);
					return next;
				}),
		);
	};

	const layoutSwitch = (
		<SegmentedControl
			value={view.layout}
			onChange={(layout) => navigate({ layout })}
			label={t(kernelMessage("renderer.calendar.layout"))}
			options={[
				{
					value: "agenda",
					label: t(kernelMessage("renderer.calendar.agenda")),
					content: t(kernelMessage("renderer.calendar.agenda")),
				},
				{
					value: "month",
					label: t(kernelMessage("renderer.calendar.month")),
					content: t(kernelMessage("renderer.calendar.month")),
				},
			]}
		/>
	);
	const monthNavigation = (
		<div className="flex items-center gap-0.5">
			<IconButton
				tone="ghost"
				label={t(kernelMessage("renderer.calendar.previous-month"))}
				onClick={() => navigate({ month: shiftMonth(view.month, -1) })}
			>
				<AppIcon size="lg" name="chevron-left" />
			</IconButton>
			<span
				aria-live="polite"
				className={clsx(
					"text-center text-body font-semibold text-text",
					compact ? "flex-1" : "min-w-32",
				)}
			>
				{labels.month(view.month)}
			</span>
			<IconButton
				tone="ghost"
				label={t(kernelMessage("renderer.calendar.next-month"))}
				onClick={() => navigate({ month: shiftMonth(view.month, 1) })}
			>
				<AppIcon size="lg" name="chevron-right" />
			</IconButton>
		</div>
	);
	const todayButton = (
		<Button
			size="sm"
			variant="outline"
			onClick={() => {
				navigate({ month: currentMonth });
				setArrival({ day: today, focus: true });
			}}
		>
			{t(kernelMessage("renderer.calendar.today"))}
		</Button>
	);

	let content: ReactNode;
	if (sourcesResult.isPending) {
		content = (
			<StatusMessage tone="pending">{t(kernelMessage("renderer.calendar.loading"))}</StatusMessage>
		);
	} else if (sourcesResult.isError && sourcesResult.data === undefined) {
		content = (
			<StatusMessage
				tone="error"
				action={{
					onClick: sourcesResult.refetch,
					label: t(kernelMessage("common.action.try-again")),
				}}
			>
				{t(kernelMessage("renderer.calendar.sources-unavailable"))}
			</StatusMessage>
		);
	} else if (sources.length === 0) {
		content = (
			<EmptyState
				icon={<AppIcon size="xl" name="calendar" />}
				title={t(kernelMessage("renderer.calendar.no-sources"))}
			/>
		);
	} else if (view.layout === "month") {
		content = (
			<MonthGrid
				today={today}
				byDay={byDay}
				labels={labels}
				compact={compact}
				month={view.month}
				onShowDay={showDay}
				weekStart={weekStart}
			/>
		);
	} else {
		content = (
			<Agenda
				today={today}
				labels={labels}
				compact={compact}
				days={[...byDay]}
				arrival={arrival}
				settled={!loading}
				onArrived={clearArrival}
				emptyLabel={t(
					kernelMessage("renderer.calendar.empty-month", { month: labels.month(view.month) }),
				)}
			/>
		);
	}

	return (
		<ManagedAssetProvider assets={assets}>
			{visible.map((source) => (
				<SourceFeed
					window={window}
					source={source}
					onState={reportFeed}
					key={JSON.stringify([
						source.sourceKey,
						source.query,
						source.subject,
						source.startAt,
						source.instantAt,
						source.precision,
						source.caption,
						source.art,
						source.done,
					])}
				/>
			))}
			<PluginScreenFrame
				width="wide"
				title={name}
				titleIcon={icon}
				actions={
					<>
						{todayButton}
						{monthNavigation}
						{layoutSwitch}
					</>
				}
				meta={
					compact ? (
						<div className="grid gap-2">
							{monthNavigation}
							<div className="flex justify-center">{layoutSwitch}</div>
						</div>
					) : undefined
				}
				barActions={
					<>
						{todayButton}
						<ScreenBarButton
							ref={sheetTrigger}
							className="relative"
							onClick={() => setSheetOpen(true)}
							label={t(kernelMessage("renderer.calendar.sources-hidden", { count: hiddenCount }))}
						>
							<AppIcon size="lg" name="sliders-horizontal" />
							{hiddenCount > 0 && (
								<span
									aria-hidden="true"
									className="absolute top-0.5 right-0.5 grid h-4.5 min-w-4.5 place-items-center rounded-pill bg-brand px-1 text-micro font-semibold text-bg"
								>
									{hiddenCount}
								</span>
							)}
						</ScreenBarButton>
					</>
				}
			>
				<div className="grid w-full" style={{ paddingBottom: safeAreaBottom + 48 }}>
					{!compact && sources.length > 0 && (
						<SourceChips
							counts={counts}
							colors={colors}
							pending={pending}
							sources={sources}
							onToggle={toggle}
						/>
					)}
					{(failed.length > 0 || truncated.length > 0 || toggleFailure !== undefined) && (
						<Notices>
							{toggleFailure !== undefined && (
								<StatusMessage tone="error">
									{t(kernelMessage("renderer.calendar.toggle-failed", { source: toggleFailure }))}
								</StatusMessage>
							)}
							{failed.map(({ feed, source }) => (
								<div
									role="alert"
									key={source.sourceKey}
									className="flex flex-wrap items-center gap-2 text-body text-danger"
								>
									<span>
										{t(kernelMessage("renderer.calendar.source-failed", { source: source.label }))}
									</span>
									<Button size="sm" variant="ghost" onClick={feed?.retry}>
										{t(kernelMessage("common.action.try-again"))}
									</Button>
								</div>
							))}
							{truncated.map(({ source }) => (
								<StatusMessage tone="pending" key={source.sourceKey}>
									{t(
										kernelMessage("renderer.calendar.truncated", {
											source: source.label,
											count: MAX_SOURCE_OCCURRENCES,
										}),
									)}
								</StatusMessage>
							))}
						</Notices>
					)}
					{content}
				</div>
			</PluginScreenFrame>
			{compact && sheetOpen && (
				<SourcesSheet
					sources={sources}
					pending={pending}
					onToggle={toggle}
					triggerRef={sheetTrigger}
					onClose={() => setSheetOpen(false)}
				/>
			)}
		</ManagedAssetProvider>
	);
}
