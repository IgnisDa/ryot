import type { EventChange } from "@ryot-io/plugin-backend-sdk/core";
import { foldChangeImages, type FoldEventChange } from "@ryot-io/plugin-backend-sdk/folds";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { jsonValueEquals } from "@ryot-io/plugin-kit/schema";

import { recordsPlatforms } from "../../shared/activity-details";
import { isPositional } from "../../shared/media-activity-profiles";
import { consumptionContributions } from "./consumption";
import {
	type FoldEvent,
	type HistoryEvent,
	isConsumption,
	isExplicitCompletion,
	isUnsourced,
	type ProgressCompletion,
	sourceRunOf,
} from "./events";
import {
	compareHistory,
	countedPositionOf,
	deriveHistory,
	latestPosition,
	type MediaFoldValue,
	sortedOccurrences,
} from "./history";

/** The subject history reads an incremental run may make; each returns only the subject's own events. */
export type MediaHistoryReads<E, R> = {
	readonly inventory: Effect.Effect<ReadonlyArray<string>, E, R>;
	readonly history: Effect.Effect<ReadonlyArray<HistoryEvent>, E, R>;
	/**
	 * Whether an episodic subject has a required episode other than `excluded` that its current cycle
	 * has not completed, with every change already written.
	 */
	readonly uncovered: (input: {
		readonly excluded: ReadonlyArray<string>;
	}) => Effect.Effect<boolean, E, R>;
	/** An episodic subject's last episode completion in history order, other than `excluded`. */
	readonly latestEpisodeCompletion: (input: {
		readonly excluded: ReadonlyArray<string>;
	}) => Effect.Effect<undefined | FoldEvent, E, R>;
	readonly completions: (input: {
		readonly until: string;
		readonly entityId: string;
	}) => Effect.Effect<ReadonlyArray<FoldEvent>, E, R>;
	/** An entity's consumption events that occurred at or after `from`, or all of them. */
	readonly entity: (input: {
		readonly entityId: string;
		readonly from: null | string;
	}) => Effect.Effect<ReadonlyArray<HistoryEvent>, E, R>;
	readonly runs: (input: {
		readonly entityId: string;
		readonly runs: ReadonlyArray<string>;
	}) => Effect.Effect<ReadonlyArray<HistoryEvent>, E, R>;
	/** At most `limit` consumption events other than `excluded` that occurred at or after `from`. */
	readonly since: (input: {
		readonly from: string;
		readonly limit: number;
		readonly excluded: ReadonlyArray<string>;
	}) => Effect.Effect<ReadonlyArray<FoldEvent>, E, R>;
};

type HistorySubject = {
	readonly id: string;
	readonly terminal: boolean;
	readonly episodic: boolean;
};

const sinceLimit = 20;

const earliest = (events: ReadonlyArray<FoldEvent>) =>
	events.reduce<undefined | FoldEvent>(
		(first, event) => (first === undefined || compareHistory(event, first) < 0 ? event : first),
		undefined,
	);

type HistoryInput<E, R> = {
	readonly subject: HistorySubject;
	readonly previous: MediaFoldValue;
	readonly reads: MediaHistoryReads<E, R>;
	readonly renameId?: (id: string) => string;
};

const recordedOf = (events: Iterable<HistoryEvent>) => {
	const recorded = new Map<string, ProgressCompletion>();
	for (const { id, completion } of events) {
		if (completion !== null) {
			recorded.set(id, completion);
		}
	}
	return recorded;
};

const deriveReplay = <E, R>(
	{ subject, previous, renameId }: Omit<HistoryInput<E, R>, "reads">,
	events: ReadonlyArray<HistoryEvent>,
	inventory: MediaHistoryReads<E, R>["inventory"],
) =>
	deriveHistory({
		events,
		subject,
		previous,
		inventory,
		recorded: recordedOf(events),
		...(renameId === undefined ? {} : { renameId }),
	});

/** Whether replaying `events` judges a coverage completion, so that it reads the inventory. */
export const replayReadsInventory = Effect.fn("replayReadsInventory")(function* (
	input: Omit<HistoryInput<never, never>, "reads">,
	events: ReadonlyArray<HistoryEvent>,
) {
	let read = false;
	yield* deriveReplay(
		input,
		events,
		Effect.sync(() => {
			read = true;
			return [];
		}),
	);
	return read;
});

export const replayMediaHistory = Effect.fn("replayMediaHistory")(function* <E, R>(
	input: HistoryInput<E, R>,
) {
	const derived = yield* deriveReplay(input, yield* input.reads.history, input.reads.inventory);
	return {
		value: derived.value,
		changes: derived.changes,
		contributions: yield* consumptionContributions(derived),
	};
});

/**
 * Folds a subject's whole history, or with `changes` only the runs they touch:
 *
 * - Each touched entity replays from the completion before its earliest change to the present, plus
 *   touched source runs in full. A completion closes only its own platform's run, so an entity that
 *   records platforms replays its whole history. A changed explicit completion of a positional title decides whether
 *   every earlier progress completes, so that replay starts at the previous explicit completion.
 * - An episodic subject's coverage spans every episode, so it replays in full unless `keepsCoverage`
 *   or `deletionKeepsCoverage` shows the change cannot alter its coverage completions.
 * - A progress event whose recorded completion changes must have its projection rewritten, so a run
 *   that cannot rewrite it, because the event's allocation run is only partly known, replays in full.
 */
export const foldMediaHistory = Effect.fn("foldMediaHistory")(function* <E, R>(
	input: HistoryInput<E, R> & { readonly changes: null | ReadonlyArray<FoldEventChange> },
) {
	if (input.changes === null) {
		return yield* replayMediaHistory(input);
	}
	const images = foldChangeImages(input.changes);
	const added = images.added.filter(isConsumption);
	const retracted = images.retracted.filter(isConsumption);
	if (added.length === 0 && retracted.length === 0) {
		return { changes: [], contributions: [], value: input.previous };
	}
	const changedIds = new Set<string>([...added, ...retracted].map(({ id }) => id));
	const deletion = added.length === 0;
	if (
		input.subject.episodic &&
		!(deletion
			? deletionKeepsCoverage(input, retracted)
			: yield* keepsCoverage(input, added, retracted, changedIds))
	) {
		return yield* replayMediaHistory(input);
	}
	const entities = [...new Set([...added, ...retracted].map(({ entityId }) => entityId))].sort();
	const read = new Map<string, HistoryEvent>();
	const window = new Map<string, FoldEvent>();
	const context = new Set<string>();
	for (const entityId of entities) {
		const touched = [...added, ...retracted].filter((event) => event.entityId === entityId);
		const runs = [
			...new Set(
				touched.flatMap((event) => {
					const run = sourceRunOf(event);
					return run === null ? [] : [run];
				}),
			),
		];
		const sourced = runs.length === 0 ? [] : yield* input.reads.runs({ runs, entityId });
		const items = added.filter(
			(event) => event.entityId === entityId && event.eventSchemaSlug === "item-complete",
		);
		const oldest = earliest(touched);
		const positional =
			touched.some((event) => isPositional(event.entitySchemaSlug)) &&
			touched.some((event) => event.eventSchemaSlug === "complete" && isUnsourced(event));
		const start =
			oldest === undefined || touched.some((event) => recordsPlatforms(event.entitySchemaSlug))
				? undefined
				: (yield* input.reads.completions({ entityId, until: oldest.occurredAt }))
						.filter(
							(event) =>
								!changedIds.has(event.id) &&
								isUnsourced(event) &&
								compareHistory(event, oldest) < 0 &&
								(!positional || isExplicitCompletion(event)),
						)
						.reduce<undefined | FoldEvent>(
							(last, event) =>
								last === undefined || compareHistory(event, last) > 0 ? event : last,
							undefined,
						);
		const touchedRuns = new Set(runs);
		for (const event of yield* input.reads.entity({ entityId, from: start?.occurredAt ?? null })) {
			read.set(event.id, event);
			window.set(event.id, event);
			const run = sourceRunOf(event);
			if (
				(run === null &&
					isUnsourced(event) &&
					start !== undefined &&
					compareHistory(event, start) <= 0) ||
				(run !== null && !touchedRuns.has(run))
			) {
				context.add(event.id);
			}
		}
		for (const event of sourced) {
			read.set(event.id, event);
		}
		for (const event of [...sourced, ...items]) {
			window.set(event.id, event);
			context.delete(event.id);
		}
	}
	for (const event of retracted) {
		window.delete(event.id);
	}
	for (const event of added) {
		window.set(event.id, event);
	}
	const scope = new Set([...window.keys(), ...retracted.map(({ id }) => id)]);
	const recorded = recordedOf(read.values());
	const derived = yield* deriveHistory({
		scope,
		recorded,
		subject: input.subject,
		previous: input.previous,
		events: [...window.values()],
		inventory: input.reads.inventory,
		...(input.subject.episodic ? { fresh: new Set(added.map(({ id }) => id)) } : {}),
	});
	// Deleting an explicit completion can let earlier progress complete, which coverage would count.
	if (input.subject.episodic && deletion && derived.changes.some(({ kind }) => kind !== "delete")) {
		return yield* replayMediaHistory(input);
	}
	const contributions = yield* consumptionContributions({ ...derived, context });
	const projected = new Set<string>(contributions.map(({ eventId }) => eventId));
	if (
		[...window.keys()].some(
			(id) =>
				!projected.has(id) &&
				!jsonValueEquals(recorded.get(id) ?? null, derived.records.get(id) ?? null),
		)
	) {
		return yield* replayMediaHistory(input);
	}
	const occurrences = sortedOccurrences([
		...input.previous.occurrences.filter(
			(value) => !(value.rule === "progress" && scope.has(value.sourceEventId)),
		),
		...derived.value.occurrences,
	]);
	const counted = deletion
		? yield* countedAfterDeletion(input, retracted, derived.changes)
		: latestPosition(input.previous.counted, derived.counted);
	const waiting = input.previous.waiting === true && !added.some(isExplicitCompletion);
	const value: MediaFoldValue = {
		occurrences,
		...(input.subject.episodic
			? {
					terminal: input.subject.terminal,
					...(waiting ? { waiting } : {}),
					...(counted ? { counted } : {}),
				}
			: {}),
	};
	return { value, contributions, changes: derived.changes };
});

/**
 * Whether an episodic subject's change leaves its coverage completions as they are, so only the
 * entities it touches replay. It must be an append, every changed event created after every existing
 * consumption event, so coverage is judged as before up to the appended events. There it can still
 * change: by restoring a lapsed coverage occurrence whose closing source is in the open cycle, by the
 * subject newly becoming terminal, or on a terminal subject once every required episode is covered.
 * An episode the append progresses may complete, so it does not count as uncovered.
 */
const keepsCoverage = Effect.fnUntraced(function* <E, R>(
	input: {
		readonly subject: HistorySubject;
		readonly previous: MediaFoldValue;
		readonly reads: MediaHistoryReads<E, R>;
	},
	added: ReadonlyArray<FoldEvent>,
	retracted: ReadonlyArray<FoldEvent>,
	changedIds: ReadonlySet<string>,
) {
	const first = earliest(added);
	const later =
		retracted.length > 0 || first === undefined
			? []
			: yield* input.reads.since({
					limit: sinceLimit,
					from: first.occurredAt,
					excluded: [...changedIds],
				});
	const simultaneous = later.some((event) =>
		added.some(({ occurredAt }) => occurredAt === event.occurredAt),
	);
	const append =
		retracted.length === 0 &&
		later.length < sinceLimit &&
		added.every((event) => later.every((existing) => compareHistory(event, existing) > 0)) &&
		!(simultaneous && added.some(isExplicitCompletion));
	if (!append || (input.subject.terminal && input.previous.terminal !== true)) {
		return false;
	}
	const episodes = added.filter(
		(event) =>
			event.entityId !== input.subject.id &&
			(event.eventSchemaSlug === "complete" || event.eventSchemaSlug === "progress"),
	);
	if (episodes.length === 0) {
		return true;
	}
	if (input.previous.waiting === true) {
		return false;
	}
	return (
		!input.subject.terminal ||
		(yield* input.reads.uncovered({
			excluded: episodes
				.filter(({ eventSchemaSlug }) => eventSchemaSlug === "progress")
				.map(({ entityId }) => entityId),
		}))
	);
});

/**
 * Whether deleting episode events leaves an episodic subject's coverage completions as they are. Every
 * stored one must be in force and close before the deleted events: a lapsed one could return, and an
 * earlier deletion changes the cycle it closed. None can be new, since an episode completion the
 * previous fold counted completes nothing, unless the subject just became terminal.
 */
const deletionKeepsCoverage = (
	{ subject, previous }: { readonly subject: HistorySubject; readonly previous: MediaFoldValue },
	retracted: ReadonlyArray<FoldEvent>,
) =>
	(!subject.terminal || previous.terminal === true) &&
	retracted.every(({ entityId }) => entityId !== subject.id) &&
	previous.occurrences.every(
		({ rule, status, written }) =>
			rule !== "coverage" ||
			(status === "active" &&
				written !== null &&
				retracted.every(
					({ occurredAt }) => Date.parse(occurredAt) > Date.parse(written.occurredAt),
				)),
	);

/** `counted` moves back to the latest remaining episode completion when its own was deleted. */
const countedAfterDeletion = Effect.fnUntraced(function* <E, R>(
	{
		reads,
		previous,
	}: { readonly previous: MediaFoldValue; readonly reads: MediaHistoryReads<E, R> },
	retracted: ReadonlyArray<FoldEvent>,
	changes: ReadonlyArray<EventChange>,
) {
	if (!retracted.some((event) => countedPositionOf(event).id === previous.counted?.id)) {
		return previous.counted;
	}
	const latest = yield* reads.latestEpisodeCompletion({
		excluded: changes.flatMap((change) => (change.kind === "delete" ? [change.eventId] : [])),
	});
	return latest === undefined ? undefined : countedPositionOf(latest);
});
