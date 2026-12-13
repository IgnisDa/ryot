import type {
	ApplicationArrangement,
	ApplicationDestination,
} from "@ryot-io/contract/modules/applications/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Formatters } from "@ryot-io/i18n/formatters";
import type { Message } from "@ryot-io/i18n/message";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	EmptyState,
	Notice,
	RowGroup,
	Skeleton,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { type ReactNode, useEffect, useId, useReducer, useState } from "react";

import { ASSISTANT_NAME } from "#/modules/assistant/presentation";
import { HISTORY_HREF } from "#/modules/shell/destinations";
import { PhotoGallery } from "#/modules/trackers/photo-gallery";
import { trackersQuery } from "#/modules/trackers/service";

import { HomeLink } from "./home-link";
import { homeActions, homeLayout } from "./layout";
import { PinnedActions } from "./pinned-actions";
import { homeQuery, type JournalPhoto, photoJournalQuery } from "./service";
import {
	elapsedOf,
	IDLE_TIMER,
	keepSessionTimerMutation,
	pauseTimer,
	type SessionTimer,
	sessionTimerQuery,
	startTimer,
} from "./session-timer";
import { ShortcutList } from "./shortcut-list";

type Arrangement = typeof ApplicationArrangement.Type;

const SECOND = 1000;

const clock = (t: ReturnType<typeof useT>, formatters: Formatters, ms: number) => {
	const total = Math.floor(ms / SECOND);
	const pad = formatters.number({ useGrouping: false, minimumIntegerDigits: 2 });
	return t(
		kernelMessage("client.app-start.session.clock", {
			seconds: pad.format(total % 60),
			minutes: pad.format(Math.floor(total / 60) % 60),
			hours: formatters.number({ useGrouping: false }).format(Math.floor(total / 3600)),
		}),
	);
};

export function SessionStart(props: {
	readonly appId: string;
	readonly compact: boolean;
	readonly readOnly: boolean;
	readonly reload: () => void;
	readonly children: ReactNode;
	readonly arrangement: undefined | Arrangement;
}) {
	const home = useRyotQuery(homeQuery);
	const data = props.arrangement;
	const pins = data === undefined ? [] : homeActions(data, homeLayout(data));
	const shortcuts = home.data?.home.length ?? 0;
	let launch: ReactNode = null;
	if (data !== undefined && pins.length > 0) {
		launch = (
			<PinnedActions
				pins={pins}
				arrangement={data}
				reload={props.reload}
				readOnly={props.readOnly}
			/>
		);
	}
	return (
		<div className="grid min-h-[70dvh] grid-rows-[1fr_auto] gap-8">
			<div className="grid content-start gap-8">
				{launch}
				{shortcuts > 0 ? (
					<ShortcutList collapseEmpty compact={props.compact} readOnly={props.readOnly} />
				) : null}
				{data !== undefined && home.data !== undefined && pins.length === 0 && shortcuts === 0 ? (
					<EmptyStart catalog={data.catalog} readOnly={props.readOnly} />
				) : null}
				{props.children}
			</div>
			<SessionTimerPanel appId={props.appId} />
		</div>
	);
}

function SessionTimerPanel(props: { readonly appId: string }) {
	const t = useT();
	const formatters = useFormatters();
	const headingId = useId();
	const schedule = useRyotSchedule();
	const stored = useRyotQuery(sessionTimerQuery, props.appId, { refreshOnMutation: false });
	const keep = useRyotMutation(keepSessionTimerMutation);
	const [changed, setChanged] = useState<null | SessionTimer>(null);
	const [finished, setFinished] = useState<null | number>(null);
	const [, tick] = useReducer((count: number) => count + 1, 0);
	const timer = changed ?? stored.data ?? IDLE_TIMER;
	const running = timer.startedAt !== null;
	const elapsed = elapsedOf(timer, schedule.now());
	useEffect(
		() => (running ? schedule.after(SECOND - (elapsed % SECOND), tick) : undefined),
		[running, elapsed, schedule],
	);
	const change = (next: SessionTimer) => {
		setChanged(next);
		keep.mutate({ timer: next, appId: props.appId });
	};
	const loading = stored.data === undefined;
	const resumeLabel = kernelMessage(
		elapsed === 0 ? "client.app-start.session.start" : "client.app-start.session.resume",
	);
	const primaryLabel = running ? kernelMessage("client.app-start.session.pause") : resumeLabel;
	return (
		<section
			aria-labelledby={headingId}
			className="sticky bottom-0 grid gap-4 rounded-xl border border-border-card bg-surface p-4 shadow-card"
		>
			<h2 id={headingId} className="text-label font-semibold text-text-muted">
				{t(kernelMessage("client.app-start.session.title"))}
			</h2>
			{finished === null ? null : (
				<Notice tone="success" icon={<AppIcon name="circle-check" />}>
					{t(
						kernelMessage("client.app-start.session.finished", {
							duration: clock(t, formatters, finished),
						}),
					)}
				</Notice>
			)}
			<p
				role="timer"
				aria-live="off"
				className="text-center text-display font-semibold text-text tabular-nums"
			>
				{clock(t, formatters, elapsed)}
			</p>
			<div className="grid grid-cols-2 gap-3">
				<Button
					size="lg"
					disabled={loading}
					variant={running ? "secondary" : "primary"}
					onClick={() => {
						const now = schedule.now();
						setFinished(null);
						change(running ? pauseTimer(timer, now) : startTimer(timer, now));
					}}
				>
					<AppIcon name={running ? "pause" : "play"} />
					{t(primaryLabel)}
				</Button>
				<Button
					size="lg"
					variant="secondary"
					disabled={loading || elapsed === 0}
					onClick={() => {
						setFinished(elapsed);
						change(IDLE_TIMER);
					}}
				>
					<AppIcon name="square" />
					{t(kernelMessage("client.app-start.session.finish"))}
				</Button>
			</div>
		</section>
	);
}

const selectedTrackerIds = (arrangement: Arrangement) =>
	arrangement.catalog.flatMap((destination) =>
		destination.kind === "tracker" &&
		destination.packageId === null &&
		arrangement.active.includes(destination.key)
			? [destination.slug]
			: [],
	);

export function PhotoStart(props: {
	readonly readOnly: boolean;
	readonly arrangement: undefined | Arrangement;
}) {
	const t = useT();
	const trackers = useRyotQuery(trackersQuery);
	const data = props.arrangement;
	if (data === undefined || trackers.data === undefined) {
		return trackers.isError ? (
			<StatusMessage
				tone="error"
				action={{ onClick: trackers.refetch, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.app-start.photos.load-failed"))}
			</StatusMessage>
		) : (
			<JournalSkeleton />
		);
	}
	const selected = new Set(selectedTrackerIds(data));
	const ids = trackers.data.flatMap((tracker) =>
		!tracker.retired &&
		selected.has(tracker.id) &&
		tracker.fields.some((field) => field.kind === "photos" && !field.retired)
			? [tracker.id]
			: [],
	);
	return ids.length === 0 ? (
		<EmptyStart catalog={data.catalog} readOnly={props.readOnly} />
	) : (
		<PhotoJournal trackerIds={ids} />
	);
}

export function EmptyStart(props: {
	readonly readOnly: boolean;
	readonly catalog: readonly ApplicationDestination[];
}) {
	const t = useT();
	const headingId = useId();
	const trackers = props.catalog.filter((destination) => destination.tracker !== undefined);
	return (
		<section className="grid gap-3" aria-labelledby={headingId}>
			<h2 id={headingId} className="text-heading font-semibold text-text">
				{t(kernelMessage("client.app-start.empty.title"))}
			</h2>
			<RowGroup>
				{trackers.map((destination) => (
					<StartLink
						key={destination.key}
						icon={destination.icon}
						href={destination.href}
						title={formatDisplayText(t, destination.name)}
					/>
				))}
				{props.readOnly ? null : (
					<>
						<StartLink
							icon="plus"
							href="/trackers/new"
							title={t(kernelMessage("client.app-start.empty.create"))}
							description={kernelMessage("client.app-start.empty.create.description")}
						/>
						<StartLink
							icon="sparkles"
							href="/assistant"
							description={kernelMessage("client.app-start.empty.ask.description")}
							title={t(kernelMessage("client.app-start.empty.ask", { name: ASSISTANT_NAME }))}
						/>
					</>
				)}
			</RowGroup>
		</section>
	);
}

function JournalSkeleton() {
	const t = useT();
	return (
		<div
			role="status"
			className="grid gap-3"
			aria-label={t(kernelMessage("common.status.loading"))}
		>
			<Skeleton className="h-4 w-32 rounded-md" />
			<div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
				<Skeleton className="aspect-square rounded-md" />
				<Skeleton className="aspect-square rounded-md" />
				<Skeleton className="aspect-square rounded-md" />
			</div>
		</div>
	);
}

function StartLink(props: {
	readonly icon: string;
	readonly href: string;
	readonly title: string;
	readonly description?: Message;
}) {
	const t = useT();
	return (
		<HomeLink
			href={props.href}
			className="flex min-h-14 items-center gap-4 px-4 py-3 transition-colors duration-100 hover:bg-hover motion-reduce:transition-none"
		>
			<AppIcon name={props.icon} className="shrink-0 text-text-muted" />
			<span className="grid min-w-0 flex-1">
				<span className="truncate text-body font-medium text-text">{props.title}</span>
				{props.description === undefined ? null : (
					<span className="text-label text-text-muted">{t(props.description)}</span>
				)}
			</span>
			<AppIcon name="chevron-right" className="shrink-0 text-text-subtle" />
		</HomeLink>
	);
}

function JournalEntry(props: { readonly entry: JournalPhoto }) {
	const formatters = useFormatters();
	const { entry } = props;
	const date =
		entry.localDate === undefined
			? formatters.dateTime({ dateStyle: "medium" }).format(Date.parse(entry.occurredAt))
			: formatters
					.dateTime({ timeZone: "UTC", dateStyle: "medium" })
					.format(Date.parse(entry.localDate));
	return (
		<li className="grid gap-3">
			<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
				<h2 className="min-w-0 text-body font-semibold text-text">{entry.title}</h2>
				<HomeLink
					href={`${HISTORY_HREF}?key=${encodeURIComponent(entry.key)}`}
					className="rounded-sm text-label text-text-muted underline-offset-4 hover:text-text hover:underline focus-visible:outline-2 focus-visible:outline-focus"
				>
					{date}
				</HomeLink>
			</div>
			<PhotoGallery ids={entry.ids} />
		</li>
	);
}

function PhotoJournal(props: { readonly trackerIds: readonly string[] }) {
	const t = useT();
	const journal = useRyotQuery(photoJournalQuery, props.trackerIds);
	if (journal.data === undefined) {
		return journal.isError ? (
			<StatusMessage
				tone="error"
				action={{ onClick: journal.refetch, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.app-start.photos.load-failed"))}
			</StatusMessage>
		) : (
			<JournalSkeleton />
		);
	}
	if (journal.data.length === 0) {
		return (
			<EmptyState
				icon={<AppIcon size="lg" name="image" />}
				title={t(kernelMessage("client.app-start.photos.empty.title"))}
				description={t(kernelMessage("client.app-start.photos.empty.description"))}
			/>
		);
	}
	return (
		<ol className="grid gap-8" aria-label={t(kernelMessage("client.app-start.photos.title"))}>
			{journal.data.map((entry) => (
				<JournalEntry entry={entry} key={entry.key} />
			))}
		</ol>
	);
}
