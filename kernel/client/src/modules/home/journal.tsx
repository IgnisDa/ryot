import type { Journal, JournalMoment } from "@ryot-io/contract/modules/applications/history";
import { deviceTimeZone } from "@ryot-io/contract/schema/time-zone";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useFormatters, useRichText, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { ManagedAssetProvider } from "@ryot-io/plugin-client-sdk/react";
import { MetricGrid } from "@ryot-io/plugin-ui-sdk";
import { formatCalendarDate } from "@ryot-io/plugin-ui-sdk/datetime";
import clsx from "clsx";
import { type ReactNode, useId } from "react";

import {
	formatHistoryTime,
	historyDays,
	historyDetails,
	historyTitle,
	historyValue,
} from "#/modules/history/presentation";
import { LibraryArt, managedImages } from "#/modules/library-search/library-art";
import { PhotoGallery } from "#/modules/trackers/photo-gallery";

import { HomeLink } from "./home-link";

const LINK =
	"rounded-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

const TITLE = "line-clamp-2 text-body font-semibold break-words text-text";

const MAX_DETAILS = 3;
const MAX_NAMES = 3;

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
			{() => (
				<MetricGrid
					compact
					variant="plain"
					metrics={[
						{ count: active, label: kernelMessage("client.home.journal.active-days") },
						...props.totals.slice(0, 5),
					].map(({ label, count }) => ({
						key: JSON.stringify(label),
						label: formatDisplayText(t, label),
						text: formatters.number().format(count),
					}))}
				/>
			)}
		</HomeSection>
	);
}

export function RecentMoments(props: { readonly rows: readonly JournalMoment[] }) {
	const formatters = useFormatters();
	const t = useT();
	return (
		<HomeSection title={t(kernelMessage("client.home.journal.recent"))}>
			{(headingId) => (
				<ManagedAssetProvider assets={managedImages(props.rows.map(({ image }) => image))}>
					<ul aria-labelledby={headingId} className="grid min-w-0 gap-4">
						{historyDays(props.rows, deviceTimeZone()).map(({ day, rows }) => (
							<li key={rows[0].key} className="grid min-w-0 gap-2">
								{day ? (
									<time dateTime={day} className="text-label font-medium text-text-muted">
										{formatCalendarDate(formatters, "longDate", day)}
									</time>
								) : null}
								{rows.map((row) => (
									<Moment row={row} key={row.key} />
								))}
							</li>
						))}
					</ul>
				</ManagedAssetProvider>
			)}
		</HomeSection>
	);
}

function HomeSection(props: {
	readonly title: string;
	readonly children: (headingId: string) => ReactNode;
}) {
	const headingId = useId();
	return (
		<section aria-labelledby={headingId} className="grid min-w-0 grid-cols-1 gap-3">
			<h2 id={headingId} className="text-body font-semibold text-text">
				{props.title}
			</h2>
			{props.children(headingId)}
		</section>
	);
}

function Moment(props: { readonly row: JournalMoment }) {
	const formatters = useFormatters();
	const t = useT();
	const { row } = props;
	const richText = useRichText(kernelMessage);
	const time = formatHistoryTime(formatters, row);
	const details = historyDetails(row).slice(0, MAX_DETAILS);
	const photos = row.photoIds ?? [];
	const title = historyTitle(t, row);
	return (
		<div className="flex min-w-0 items-start gap-3 border-b border-border py-3">
			<LibraryArt large label={title} icon={row.icon} image={row.image} />
			<div className="grid min-w-0 flex-1 content-start gap-2">
				<div className="grid min-w-0 content-start gap-1">
					{row.href === null ? (
						<p className={TITLE}>{title}</p>
					) : (
						<HomeLink href={row.href} className={clsx(LINK, TITLE)}>
							{title}
						</HomeLink>
					)}
					{row.items === undefined ? (
						<p className="text-label text-text-muted">
							{time === null
								? formatDisplayText(t, row.label)
								: richText("common.format.metadata", {
										rest: time,
										first: formatDisplayText(t, row.label),
									})}
						</p>
					) : (
						<ul className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-label text-text-muted">
							{row.items.slice(0, MAX_NAMES).map((item) => (
								<li key={item.href} className="min-w-0 truncate">
									<HomeLink href={item.href} className={LINK}>
										{formatDisplayText(t, item.title)}
									</HomeLink>
								</li>
							))}
						</ul>
					)}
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
		</div>
	);
}
