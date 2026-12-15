import type { HistoryRow, Journal } from "@ryot-io/contract/modules/applications/history";
import { deviceTimeZone } from "@ryot-io/contract/schema/time-zone";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { type ReactNode, useId } from "react";

import {
	formatHistoryTime,
	historyDays,
	historyDetails,
	historyTitle,
	historyValue,
} from "#/modules/history/presentation";
import { HISTORY_HREF } from "#/modules/shell/destinations";
import { PhotoGallery } from "#/modules/trackers/photo-gallery";

import { HomeLink } from "./home-link";

const LINK =
	"rounded-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

const MAX_DETAILS = 3;

const entryHref = (key: string) => `${HISTORY_HREF}?${new URLSearchParams({ key })}`;

export const hasActivity = (journal: Journal) =>
	journal.recent.length > 0 || (journal.days ?? []).some((day) => day.count > 0);

export function Week(props: {
	readonly days: NonNullable<Journal["days"]>;
	readonly totals: NonNullable<Journal["totals"]>;
}) {
	const t = useT();
	const formatters = useFormatters();
	const active = props.days.filter((day) => day.count > 0).length;
	if (!active) {
		return null;
	}
	return (
		<HomeSection title={t(kernelMessage("client.home.journal.week"))}>
			{(heading) => (
				<dl
					aria-labelledby={heading}
					className="grid grid-cols-2 gap-4 border-y border-border py-4"
				>
					{[
						{ count: active, label: kernelMessage("client.home.journal.active-days") },
						...props.totals.slice(0, 5),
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
		</HomeSection>
	);
}

export function RecentMoments(props: { readonly rows: readonly HistoryRow[] }) {
	const formatters = useFormatters();
	const t = useT();
	return (
		<HomeSection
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
		</HomeSection>
	);
}

function HomeSection(props: {
	readonly title: string;
	readonly action?: ReactNode;
	readonly children: (headingId: string) => ReactNode;
}) {
	const headingId = useId();
	return (
		<section aria-labelledby={headingId} className="grid min-w-0 grid-cols-1 gap-3">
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

function Moment(props: { readonly row: HistoryRow }) {
	const formatters = useFormatters();
	const t = useT();
	const { row } = props;
	const details = historyDetails(row).slice(0, MAX_DETAILS);
	const photos = row.photoIds ?? [];
	return (
		<div className="grid min-w-0 content-start gap-2 border-b border-border py-3">
			<div className="grid min-w-0 content-start gap-1">
				<HomeLink
					href={entryHref(row.key)}
					className={clsx(LINK, "line-clamp-2 text-body font-semibold break-words text-text")}
				>
					{historyTitle(t, row)}
				</HomeLink>
				<p className="flex flex-wrap gap-x-3 gap-y-0.5 text-label text-text-muted">
					<span>{formatDisplayText(t, row.label)}</span>
					{formatHistoryTime(formatters, row)}
				</p>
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
