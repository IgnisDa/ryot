import type { Formatters } from "@ryot-io/plugin-client-sdk/react";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";
import { compareCodeUnits } from "@ryot-io/plugin-kit/schema";

import type {
	MediaFlatActivityEvent,
	MediaFlatActivityMediaEvent,
} from "../../shared/media-recipes";
import type { MediaCopy, MediaText } from "../messages";
import { mediaPositionLabel } from "./activity-copy";
import {
	absorbProgressRun,
	type ActivityAnchor,
	anchorOf,
	eventRef,
	type MediaActivityBeatRow,
	type MediaActivityCollectionRow,
	type MediaActivityCompletionRow,
	type MediaActivityEventRef,
	type MediaActivityFigure,
	type MediaActivityLibraryRow,
	type MediaActivityProgressRun,
	type MediaActivityReviewRow,
	mediaActivityRowsView,
	type MediaActivityRunMerge,
	type MediaActivitySpan,
	mediaActivitySpanLabel,
	type MediaActivityTimeline,
	mediaBeatRow,
	mediaCollectionRow,
	mediaCompletionRow,
	mediaLibraryRow,
	mediaReviewRow,
	mergeProgressRuns,
} from "./activity-timeline";

export type MediaFlatActivityView<Subject, Extra = unknown> = {
	readonly summary: MediaFlatActivitySummary;
	readonly timeline: MediaFlatActivityTimeline<Subject, Extra>;
};

export type MediaFlatActivitySummary = {
	readonly completions: number;
	readonly span: MediaActivitySpan;
	readonly progress: undefined | LatestProgress;
	readonly processing?: "ready" | "failed" | "pending";
	readonly amount: { readonly total: number; readonly missing: number };
};

export type MediaFlatActivityProgressRow<Extra> = ActivityAnchor & {
	readonly extra: Extra;
	readonly type: "progress";
	readonly percent: number | undefined;
	readonly run?: MediaActivityProgressRun;
	readonly events: readonly MediaActivityEventRef[];
	readonly position: MediaFlatActivityMediaEvent["position"];
};

export type MediaFlatActivityRow<Subject, Extra = unknown> =
	| MediaActivityLibraryRow
	| MediaFlatActivityItemRow
	| MediaActivityCollectionRow
	| MediaActivityCompletionRow
	| MediaActivityReviewRow<Subject>
	| MediaFlatActivityProgressRow<Extra>
	| MediaFlatActivitySnapshotRow<Extra>
	| MediaActivityBeatRow<MediaFlatActivityBeat>;

type LatestProgress = Pick<MediaFlatActivityProgressRow<unknown>, "percent" | "position">;

type MediaFlatActivitySnapshotRow<Extra> = ActivityAnchor & {
	readonly extra: Extra;
	readonly type: "snapshot";
};

type MediaFlatActivityTimeline<Subject, Extra = unknown> = MediaActivityTimeline<
	MediaFlatActivityRow<Subject, Extra>
>;

type MediaFlatActivityBeat = Exclude<
	MediaFlatActivityMediaEvent["eventSchemaSlug"],
	"review" | "complete" | "progress" | "list-state" | "item-complete" | "add-to-media-library"
>;

type MediaFlatActivityItemRow = ActivityAnchor & {
	readonly type: "item";
	readonly events: readonly MediaActivityEventRef[];
	readonly item: MediaFlatActivityMediaEvent["position"];
};

const parentRow = <Subject, Extra>(
	event: MediaFlatActivityMediaEvent<Extra>,
	subject: Subject,
): MediaFlatActivityRow<Subject, Extra> => {
	if (event.eventSchemaSlug === "add-to-media-library") {
		return mediaLibraryRow(event);
	}
	if (event.eventSchemaSlug === "complete") {
		return mediaCompletionRow(event);
	}
	if (event.eventSchemaSlug === "item-complete") {
		return {
			...anchorOf(event, "item"),
			type: "item",
			item: event.position,
			events: [eventRef(event)],
		};
	}
	if (event.eventSchemaSlug === "review") {
		return {
			...mediaReviewRow(event, subject),
			...(event.position === null ? {} : { position: event.position }),
		};
	}
	if (event.eventSchemaSlug === "progress") {
		return {
			...anchorOf(event, "progress"),
			extra: event,
			type: "progress",
			position: event.position,
			events: [eventRef(event)],
			percent: event.progressPercent ?? undefined,
		};
	}
	if (event.eventSchemaSlug === "list-state") {
		return { ...anchorOf(event, "snapshot"), extra: event, type: "snapshot" };
	}
	return mediaBeatRow(event, event.eventSchemaSlug);
};

export const mediaFlatActivityRow = <Subject, Extra>(
	event: MediaFlatActivityEvent<Extra>,
	subject: Subject,
) =>
	event.kind === "media" ? parentRow<Subject, Extra>(event, subject) : mediaCollectionRow(event);

const mediaFlatActivityPredicates = {
	isCompletion: (row: MediaFlatActivityRow<unknown>) => row.type === "completion",
	isWatching: (row: MediaFlatActivityRow<unknown>) =>
		row.type === "progress" || row.type === "item",
};

const latestProgress = (
	rows: readonly MediaFlatActivityRow<unknown>[],
): undefined | LatestProgress => {
	const [latest] = rows
		.flatMap((row) =>
			row.type === "progress" && (row.position !== null || row.percent !== undefined) ? [row] : [],
		)
		.sort((left, right) => compareCodeUnits(right.occurredAt, left.occurredAt));
	return latest;
};

/** Records on different platforms are separate playthroughs, so their rows never merge. */
const samePlaythrough = (
	current: { readonly events: readonly MediaActivityEventRef[] },
	next: { readonly events: readonly MediaActivityEventRef[] },
) => current.events[0]?.properties["platform"] === next.events[0]?.properties["platform"];

export const mergeFlatRuns =
	<Subject, Extra>(
		sameTarget: (
			current: MediaFlatActivityProgressRow<Extra>,
			next: MediaFlatActivityProgressRow<Extra>,
		) => boolean,
	) =>
	(
		current: MediaFlatActivityRow<Subject, Extra>,
		next: MediaFlatActivityRow<Subject, Extra>,
	): undefined | MediaFlatActivityRow<Subject, Extra> => {
		if (current.type === "progress" && next.type === "progress") {
			return sameTarget(current, next) && samePlaythrough(current, next)
				? mergeProgressRuns(current, next)
				: undefined;
		}
		return current.type === "completion" &&
			next.type === "progress" &&
			current.dateKey === next.dateKey &&
			samePlaythrough(current, next)
			? absorbProgressRun(current, next)
			: undefined;
	};

export const mediaFlatActivityView = <Subject, Extra>(input: {
	readonly subject: Subject;
	readonly truncated: boolean;
	readonly completions: number;
	readonly processing?: "ready" | "failed" | "pending";
	readonly events: readonly MediaFlatActivityEvent<Extra>[];
	readonly amount: { readonly total: number; readonly missing: number };
	readonly merge: MediaActivityRunMerge<MediaFlatActivityRow<Subject, Extra>>;
}): undefined | MediaFlatActivityView<Subject, Extra> => {
	const rows = input.events.map((event) => mediaFlatActivityRow(event, input.subject));
	const view = mediaActivityRowsView(
		rows,
		mediaFlatActivityPredicates,
		input.truncated,
		input.merge,
	);
	if (view === undefined) {
		return undefined;
	}
	return {
		timeline: view.timeline,
		summary: {
			...(input.processing === undefined ? {} : { processing: input.processing }),
			span: view.span,
			amount: input.amount,
			completions: input.completions,
			progress: latestProgress(rows),
		},
	};
};

const progressValue = (text: MediaText, { percent, position }: LatestProgress) =>
	position === null
		? text("activity.figure-percent", { percent: (percent ?? 0) / 100 })
		: mediaPositionLabel(text, position);

export const mediaFlatActivityFigures = (
	{ text, local, formatters }: MediaCopy,
	summary: MediaFlatActivitySummary,
	labels: {
		readonly completions: string;
		readonly measure: {
			readonly label: LocalMessage;
			readonly value: (
				formatters: Formatters,
				amount: MediaFlatActivitySummary["amount"],
			) => string;
		};
	},
): readonly MediaActivityFigure[] => {
	if (summary.processing === "pending" || summary.processing === "failed") {
		return [
			{
				detail: undefined,
				label: text("activity.figure-consumption"),
				value:
					summary.processing === "failed"
						? text("activity.figure-repair-failed")
						: text("activity.figure-updating"),
			},
		];
	}
	const span = mediaActivitySpanLabel(text, formatters, summary.span);
	const leading =
		summary.completions === 0 && summary.progress !== undefined
			? { label: text("primitives.progress"), value: progressValue(text, summary.progress) }
			: { label: labels.completions, value: formatters.number().format(summary.completions) };
	const hasAmount = summary.amount.total !== 0 || summary.amount.missing !== 0;
	return [
		{ ...leading, detail: undefined },
		...(hasAmount
			? [
					{
						detail: undefined,
						label: local(labels.measure.label),
						value: labels.measure.value(formatters, summary.amount),
					},
				]
			: []),
		{ label: span.label, value: span.value, detail: span.detail },
	];
};
