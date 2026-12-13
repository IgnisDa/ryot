import { localDateOf } from "@ryot-io/contract/modules/analytics/calendar";
import type {
	TrackerAnswers,
	TrackerDefinition,
	TrackerLocation,
	TrackerRatings,
} from "@ryot-io/contract/modules/applications/trackers";
import { fromScale } from "@ryot-io/contract/modules/events/rating-scale";
import { deviceTimeZone } from "@ryot-io/contract/schema/time-zone";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Formatters } from "@ryot-io/i18n/formatters";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	Chip,
	ChipButton,
	EmptyState,
	IconButton,
	RatingValue,
	RowGroup,
	TimelineEntry,
	TimelineGroup,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { useRef, useState } from "react";

import { formatDateTime } from "#/modules/ui/date-time";

import { JournalMap } from "./journal-map";
import { LinkedTimeline } from "./links-input";
import { PhotoGallery } from "./photo-gallery";
import { formatAnswer } from "./records-answers";
import { AnswerList } from "./records-entry";
import type { TrackerRecordEntry } from "./records-service";
import { shareableAnswers } from "./sharing";

export type RowStory = {
	readonly key: string;
	readonly name: string;
	readonly visits: number;
	readonly loved: boolean;
	readonly favorite: boolean;
	readonly latest: LatestOpinion;
};
type Answer = TrackerAnswers[string];
type Rating = TrackerRatings["rows"][number];
type Structured = Extract<Answer, { readonly kind: string }>;
type LatestOpinion = {
	readonly day: string;
	readonly rating: null | number;
	readonly again: null | boolean;
};

const STRONG_RATING = 4;

const isStructured = (value: Answer | undefined): value is Structured =>
	typeof value === "object" && "kind" in value;

const isKind = <K extends Structured["kind"]>(
	value: Answer | undefined,
	kind: K,
): value is Extract<Structured, { readonly kind: K }> => isStructured(value) && value.kind === kind;

const entryDay = (entry: TrackerRecordEntry) =>
	localDateOf(entry.localDate ?? entry.occurredAt, deviceTimeZone());

const formatDay = (formatters: Formatters, day: string) =>
	formatters
		.dateTime({ timeZone: "UTC", dateStyle: "medium" })
		.format(new Date(`${day}T00:00:00Z`));

const formatTime = (formatters: Formatters, entry: TrackerRecordEntry) =>
	formatters.dateTime({ timeStyle: "short" }).format(new Date(entry.occurredAt));

const entryLocation = (definition: TrackerDefinition, entry: TrackerRecordEntry) =>
	definition.fields.reduce<null | TrackerLocation>((found, field) => {
		const answer = entry.answers[field.id];
		return found ?? (isKind(answer, "location") ? answer : null);
	}, null);

const ratingRows = (entry: TrackerRecordEntry) =>
	Object.values(entry.answers).flatMap((value) => (isKind(value, "ratings") ? value.rows : []));

const dayGroups = (entries: readonly TrackerRecordEntry[]) =>
	entries.reduce<Array<{ readonly day: string; readonly entries: TrackerRecordEntry[] }>>(
		(groups, entry) => {
			const day = entryDay(entry);
			const last = groups.at(-1);
			if (last?.day === day) {
				last.entries.push(entry);
			} else {
				groups.push({ day, entries: [entry] });
			}
			return groups;
		},
		[],
	);

/** Row stories across visits, newest entry first; a row is the same row when its name matches. */
export const rowStories = (entries: readonly TrackerRecordEntry[]): readonly RowStory[] => {
	const stories = new Map<
		string,
		{ name: string; visits: number; favorite: boolean; ratings: number[]; latest: LatestOpinion }
	>();
	for (const entry of entries) {
		const day = entryDay(entry);
		const seen = new Set<string>();
		for (const row of ratingRows(entry)) {
			const key = row.name.trim().toLocaleLowerCase();
			const story = stories.get(key);
			if (story === undefined) {
				stories.set(key, {
					visits: 1,
					name: row.name,
					favorite: row.favorite,
					ratings: row.rating === null ? [] : [row.rating],
					latest: { day, again: row.again, rating: row.rating },
				});
				seen.add(key);
				continue;
			}
			if (row.rating !== null) {
				story.ratings.push(row.rating);
			}
			story.latest = {
				day: story.latest.day,
				again: story.latest.again ?? row.again,
				rating: story.latest.rating ?? row.rating,
			};
			if (!seen.has(key)) {
				seen.add(key);
				story.visits += 1;
			}
		}
	}
	return [...stories].map(([key, story]) => ({
		key,
		name: story.name,
		latest: story.latest,
		visits: story.visits,
		favorite: story.favorite,
		loved:
			!story.favorite &&
			story.ratings.length > 1 &&
			story.ratings.every((rating) => rating >= STRONG_RATING),
	}));
};

export function ReturnSummary(props: { readonly entries: readonly TrackerRecordEntry[] }) {
	const t = useT();
	const formatters = useFormatters();
	const stories = rowStories(props.entries);
	const favorites = stories.filter((story) => story.favorite);
	const loved = stories.filter((story) => story.loved);
	const repeated = stories
		.filter((story) => story.visits > 1)
		.sort((left, right) => right.visits - left.visits);
	if (favorites.length === 0 && loved.length === 0 && repeated.length === 0) {
		return null;
	}
	return (
		<div className="grid gap-4">
			<StoryChips
				favorite
				stories={favorites}
				heading={t(kernelMessage("client.records.return.favorites"))}
			/>
			<StoryChips
				stories={loved}
				favorite={false}
				heading={t(kernelMessage("client.records.return.loved"))}
			/>
			{repeated.length === 0 ? null : (
				<section className="grid gap-2">
					<h3 className="text-label font-semibold text-text-muted">
						{t(kernelMessage("client.records.return.repeated"))}
					</h3>
					<RowGroup>
						<ul className="divide-y divide-border">
							{repeated.map((story) => (
								<li key={story.key} className="flex items-center gap-3 px-4 py-2.5">
									<span className="grid min-w-0 flex-1">
										<span className="truncate text-body font-medium text-text">{story.name}</span>
										<span className="text-label text-text-muted">
											{t(
												kernelMessage("client.records.return.detail", {
													count: story.visits,
													date: formatDay(formatters, story.latest.day),
												}),
											)}
										</span>
									</span>
									<OpinionTags again={story.latest.again} rating={story.latest.rating} />
								</li>
							))}
						</ul>
					</RowGroup>
				</section>
			)}
		</div>
	);
}

export function JournalTimeline(props: {
	readonly compact: boolean;
	readonly showItem: boolean;
	readonly selected?: string | undefined;
	readonly definition: TrackerDefinition;
	readonly entries: readonly TrackerRecordEntry[];
	readonly onShare: (entry: TrackerRecordEntry) => void;
	readonly onOpen: undefined | ((entry: TrackerRecordEntry) => void);
}) {
	const t = useT();
	const formatters = useFormatters();
	return (
		<div className="grid gap-6">
			{dayGroups(props.entries).map((group) => (
				<TimelineGroup
					key={group.day}
					compact={props.compact}
					label={formatDay(formatters, group.day)}
				>
					{group.entries.map((entry) => {
						const when = formatDateTime(formatters, entry.occurredAt);
						const time = entry.localDate === undefined ? formatTime(formatters, entry) : null;
						const title = props.showItem ? entry.itemName : (time ?? props.definition.entryName);
						return (
							<TimelineEntry
								key={entry.id}
								meta={props.showItem && time !== null ? <span>{time}</span> : undefined}
								marker={{
									emphasis: entry.id === props.selected,
									tone: entry.id === props.selected ? "accent" : "muted",
								}}
								title={
									<span
										tabIndex={-1}
										data-entry={entry.id}
										className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-focus"
									>
										{title}
									</span>
								}
								actions={
									<span className="-mt-1 flex shrink-0 items-center">
										{props.onOpen === undefined ? null : (
											<IconButton
												onClick={() => props.onOpen?.(entry)}
												label={t(
													kernelMessage("client.records.entry.edit-label", {
														when,
														item: entry.itemName,
													}),
												)}
											>
												<AppIcon name="pencil" />
											</IconButton>
										)}
										{shareableAnswers(t, formatters, props.definition, entry.answers).length > 0 ? (
											<IconButton
												onClick={() => props.onShare(entry)}
												label={t(
													kernelMessage("client.sharing.open-label", {
														when,
														item: entry.itemName,
													}),
												)}
											>
												<AppIcon name="share" />
											</IconButton>
										) : null}
									</span>
								}
							>
								<EntryContent entry={entry} definition={props.definition} />
							</TimelineEntry>
						);
					})}
				</TimelineGroup>
			))}
		</div>
	);
}

export function JournalHistory(props: {
	readonly compact: boolean;
	readonly definition: TrackerDefinition;
	readonly entries: readonly TrackerRecordEntry[];
	readonly onShare: (entry: TrackerRecordEntry) => void;
	readonly onOpen: undefined | ((entry: TrackerRecordEntry) => void);
}) {
	const t = useT();
	const timeline = useRef<HTMLDivElement>(null);
	const [yesOnly, setYesOnly] = useState(false);
	const [selected, setSelected] = useState<string | undefined>(undefined);
	const { definition } = props;
	const revisit = definition.fields.find(
		(field) => field.id === definition.revisitFieldId && !field.retired,
	);
	const entries =
		revisit !== undefined && yesOnly
			? props.entries.filter((entry) => entry.answers[revisit.id] === true)
			: props.entries;
	const points = entries.flatMap((entry) => {
		const location = entryLocation(definition, entry);
		return location === null
			? []
			: [
					{
						id: entry.id,
						name: entry.itemName,
						latitude: location.latitude,
						longitude: location.longitude,
					},
				];
	});
	const select = (id: string) => {
		setSelected(id);
		const target = timeline.current?.querySelector<HTMLElement>(`[data-entry="${CSS.escape(id)}"]`);
		target?.scrollIntoView({ block: "center" });
		target?.focus({ preventScroll: true });
	};
	return (
		<div className="grid gap-4">
			{revisit === undefined ? null : (
				<div className="flex">
					<ChipButton
						pressed={yesOnly}
						onClick={() => setYesOnly(!yesOnly)}
						icon={<AppIcon name={yesOnly ? "check" : "rotate-ccw"} />}
						aria-label={t(
							kernelMessage("client.records.journal.yes-only", { field: revisit.name }),
						)}
					>
						{revisit.name}
					</ChipButton>
				</div>
			)}
			{definition.map === true && points.length > 0 ? (
				<section className="grid gap-2">
					<JournalMap points={points} onSelect={select} />
					{points.length < entries.length ? (
						<p className="text-label text-text-muted">
							{t(
								kernelMessage("client.records.journal.unplaced", {
									count: entries.length - points.length,
								}),
							)}
						</p>
					) : null}
				</section>
			) : null}
			{entries.length === 0 ? (
				<EmptyState
					icon={<AppIcon size="lg" name="search-x" />}
					title={t(kernelMessage("client.records.no-matches"))}
				/>
			) : (
				<div ref={timeline}>
					<JournalTimeline
						showItem
						entries={entries}
						selected={selected}
						onOpen={props.onOpen}
						definition={definition}
						compact={props.compact}
						onShare={props.onShare}
					/>
				</div>
			)}
		</div>
	);
}

function StoryChips(props: {
	readonly heading: Text;
	readonly favorite: boolean;
	readonly stories: readonly RowStory[];
}) {
	const t = useT();
	return props.stories.length === 0 ? null : (
		<section className="grid gap-2">
			<h3 className="text-label font-semibold text-text-muted">{props.heading}</h3>
			<ul className="flex flex-wrap gap-1.5">
				{props.stories.map((story) => (
					<li key={story.key}>
						<Chip checked={props.favorite} label={formatDisplayText(t, story.name)} />
					</li>
				))}
			</ul>
		</section>
	);
}

function OpinionTags(props: Pick<Rating, "again" | "rating">) {
	const t = useT();
	return (
		<span className="flex shrink-0 items-center gap-2 text-label">
			{props.rating === null ? null : (
				<RatingValue scale="five" rating={fromScale(props.rating, "five")} />
			)}
			{props.again === null ? null : (
				<span
					className={clsx(
						"flex items-center gap-1",
						props.again ? "text-success" : "text-text-muted",
					)}
				>
					<AppIcon size="xs" name={props.again ? "rotate-ccw" : "minus"} />
					{t(
						kernelMessage(
							props.again ? "client.records.journal.again" : "client.records.journal.not-again",
						),
					)}
				</span>
			)}
		</span>
	);
}

function RatingRows(props: { readonly name: string; readonly rows: readonly Rating[] }) {
	const t = useT();
	return (
		<div className="grid gap-1">
			<p className="text-label text-text-muted">{props.name}</p>
			<ul className="grid gap-1">
				{props.rows.map((row) => (
					<li key={row.id} className="flex min-w-0 items-center gap-3">
						<span className="flex min-w-0 flex-1 items-center gap-1.5 text-body text-text">
							<span className="truncate">{row.name}</span>
							{row.favorite ? (
								<span className="flex shrink-0 text-accent">
									<AppIcon size="xs" name="heart" />
									<span className="sr-only">
										{t(kernelMessage("client.records.journal.favorite"))}
									</span>
								</span>
							) : null}
						</span>
						<OpinionTags again={row.again} rating={row.rating} />
					</li>
				))}
			</ul>
		</div>
	);
}

function EntryContent(props: {
	readonly entry: TrackerRecordEntry;
	readonly definition: TrackerDefinition;
}) {
	const t = useT();
	const formatters = useFormatters();
	const { answers } = props.entry;
	const plain = props.definition.fields.flatMap((field) => {
		const answer = answers[field.id];
		const value = isStructured(answer) ? null : formatAnswer(t, formatters, field, answer);
		return value === null ? [] : [{ value, id: field.id, name: field.name }];
	});
	const location = entryLocation(props.definition, props.entry);
	const number = formatters.number({ maximumFractionDigits: 4 });
	return (
		<div className="grid gap-3 pt-1">
			{plain.length > 0 ? <AnswerList answers={plain} /> : null}
			{props.definition.fields.map((field) => {
				const answer = answers[field.id];
				if (!isStructured(answer)) {
					return null;
				}
				if (answer.kind === "ratings") {
					return <RatingRows key={field.id} name={field.name} rows={answer.rows} />;
				}
				if (answer.kind === "photos") {
					return <PhotoGallery key={field.id} ids={answer.ids} />;
				}
				if (answer.kind === "links") {
					return <LinkedTimeline key={field.id} entries={answer.entries} />;
				}
				return null;
			})}
			{location === null ? null : (
				<p className="flex items-center gap-1.5 text-label text-text-muted">
					<AppIcon size="xs" name="globe" />
					{t(
						kernelMessage("client.records.journal.location", {
							latitude: number.format(location.latitude),
							longitude: number.format(location.longitude),
						}),
					)}
				</p>
			)}
		</div>
	);
}
