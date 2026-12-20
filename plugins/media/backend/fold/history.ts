import {
	createEventChange,
	deleteEventChange,
	type EventChange,
	existingEntity,
	updateEventChange,
} from "@ryot-io/plugin-backend-sdk/core";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import type { JsonValue } from "@ryot-io/plugin-kit/schema";
import { compareCodeUnits, EntityId, EventId, jsonValueEquals } from "@ryot-io/plugin-kit/schema";

import { mediaActivityDetailKeys, mediaActivityDetails } from "../../shared/activity-details";
import { mergeConsumedOn } from "../../shared/consumed-on";
import { ConsumptionBasis, progressReachesTotal } from "../../shared/consumption";
import { isPositional } from "../../shared/media-activity-profiles";
import {
	completionKeyOf,
	type FoldEvent,
	isExplicitCompletion,
	type ProgressCompletion,
	sourceRunOf,
} from "./events";

const WrittenOutput = Schema.Struct({
	entityId: Schema.String,
	orderKey: Schema.String,
	occurredAt: Schema.String,
	orderCreatedAt: Schema.String,
	sessionEntityId: Schema.NullOr(Schema.String),
	properties: Schema.Record(Schema.String, Schema.Json),
});
type WrittenOutput = typeof WrittenOutput.Type;

/**
 * A coverage occurrence keeps what it last wrote, so a replay tells a writer's edit or deletion of its
 * completion. A progress occurrence is kept only while a writer has deleted (`suppressed`) or edited
 * (`overridden`) its completion; what the fold wrote from a progress source lives in that source's
 * projection instead, so the value does not grow with the progress a title completes.
 */
const Occurrence = Schema.Struct({
	key: Schema.String,
	silent: Schema.Boolean,
	sourceEventId: Schema.String,
	written: Schema.NullOr(WrittenOutput),
	covered: Schema.optionalKey(Schema.Int),
	rule: Schema.Literals(["progress", "coverage"]),
	status: Schema.Literals(["active", "inactive", "suppressed", "overridden"]),
});
type Occurrence = typeof Occurrence.Type;

const HistoryPosition = Schema.Struct({
	id: Schema.String,
	orderKey: Schema.String,
	occurredAt: Schema.String,
	orderCreatedAt: Schema.String,
});
type HistoryPosition = typeof HistoryPosition.Type;

/**
 * An episodic subject also keeps whether it was terminal, `counted`, the latest episode completion
 * source its coverage has counted, and `waiting` while a coverage occurrence that did not restore
 * still has its closing source in the open cycle.
 */
export const MediaFoldValue = Schema.Struct({
	occurrences: Schema.Array(Occurrence),
	terminal: Schema.optionalKey(Schema.Boolean),
	counted: Schema.optionalKey(HistoryPosition),
	waiting: Schema.optionalKey(Schema.Literal(true)),
});
export type MediaFoldValue = typeof MediaFoldValue.Type;

const renamedKey = (key: string, renameId: (id: string) => string) =>
	key.split(":").map(renameId).join(":");

/**
 * Takes on the occurrences of subjects merged or restored into this one, so what a user suppressed and the
 * completions covered there carry over. Their outputs are compared afresh, because their IDs changed;
 * `renameId` gives an ID they hold what it now is.
 */
export const absorbFoldValues = (
	previous: MediaFoldValue,
	absorbed: ReadonlyArray<{
		readonly value: MediaFoldValue;
		readonly ids: Readonly<Record<string, string>>;
	}>,
) => {
	const occurrences = new Map(previous.occurrences.map((value) => [value.key, value]));
	let counted = previous.counted;
	const renamed = new Map(absorbed.flatMap(({ ids }) => Object.entries(ids)));
	const id = (token: string) => renamed.get(token) ?? token;
	for (const { value } of absorbed) {
		for (const occurrence of value.occurrences) {
			const key = renamedKey(occurrence.key, id);
			if (!occurrences.has(key)) {
				occurrences.set(key, {
					...occurrence,
					key,
					written: null,
					sourceEventId: id(occurrence.sourceEventId),
				});
			}
		}
		if (value.counted) {
			counted = latestPosition(counted, {
				...value.counted,
				id: id(value.counted.id),
				orderKey: id(value.counted.orderKey),
			});
		}
	}
	return {
		renameId: id,
		value: {
			...previous,
			occurrences: [...occurrences.values()],
			...(counted ? { counted } : {}),
		} satisfies MediaFoldValue,
	};
};

type HistorySubject = {
	readonly id: string;
	readonly terminal: boolean;
	readonly episodic: boolean;
};

type Desired = {
	readonly anchor: FoldEvent;
	readonly output: WrittenOutput;
	readonly occurrence: Occurrence;
	readonly suffix: "parent" | "complete";
};

const time = (value: string) => Date.parse(value);

export const sortedOccurrences = (values: ReadonlyArray<Occurrence>) =>
	[...values].sort((left, right) => compareCodeUnits(left.key, right.key));

const statusOf = (prior: undefined | Occurrence): Occurrence["status"] =>
	prior === undefined || prior.status === "inactive" ? "active" : prior.status;

/** History order: occurrence time, source creation time, then source order key and ID. */
export const compareHistory = (left: HistoryPosition, right: HistoryPosition) =>
	time(left.occurredAt) - time(right.occurredAt) ||
	time(left.orderCreatedAt) - time(right.orderCreatedAt) ||
	compareCodeUnits(left.orderKey, right.orderKey) ||
	compareCodeUnits(left.id, right.id);

const positionOf = ({ id, orderKey, occurredAt, orderCreatedAt }: HistoryPosition) => ({
	id,
	orderKey,
	occurredAt,
	orderCreatedAt,
});

export const latestPosition = (
	left: undefined | HistoryPosition,
	right: undefined | HistoryPosition,
): undefined | HistoryPosition => {
	if (left === undefined || right === undefined) {
		return left ?? right;
	}
	return compareHistory(right, left) > 0 ? right : left;
};

const written = (event: FoldEvent): WrittenOutput => ({
	entityId: event.entityId,
	orderKey: event.orderKey,
	properties: event.properties,
	occurredAt: event.occurredAt,
	orderCreatedAt: event.orderCreatedAt,
	sessionEntityId: event.sessionEntityId,
});

const optional = (key: string, value: JsonValue | undefined, keep: boolean) =>
	keep && value !== undefined ? { [key]: value } : {};

const consumedOnOf = (event: FoldEvent) => {
	const value = event.properties["consumedOn"];
	return Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];
};

/** The details a progress event passes to the completion it reaches, as it recorded them. */
const inheritedDetails = (source: FoldEvent) =>
	Object.fromEntries(
		mediaActivityDetailKeys.flatMap((key) => {
			const value = source.properties[key];
			return mediaActivityDetails[key].inherited && value !== undefined ? [[key, value]] : [];
		}),
	);

const progressKeyPrefix = "progress:";

const progressSourceOf = (key: string) =>
	key.startsWith(progressKeyPrefix) ? key.slice(progressKeyPrefix.length) : undefined;

const completionOutput = (input: {
	readonly key: string;
	readonly silent: boolean;
	readonly anchor: FoldEvent;
	readonly closing: FoldEvent;
	readonly suffix: Desired["suffix"];
	readonly properties: Readonly<Record<string, JsonValue>>;
	readonly target: { readonly entityId: string; readonly sessionEntityId: null | string };
}): WrittenOutput => ({
	...input.target,
	orderKey: `${input.anchor.orderKey}~${input.suffix}`,
	occurredAt: new Date(time(input.closing.occurredAt)).toISOString(),
	orderCreatedAt: new Date(time(input.anchor.orderCreatedAt)).toISOString(),
	properties: { completionKey: input.key, completionSilent: input.silent, ...input.properties },
});

const progressCompletion = (source: FoldEvent, key: string, silent: boolean) =>
	completionOutput({
		key,
		silent,
		anchor: source,
		closing: source,
		suffix: "complete",
		target: { entityId: source.entityId, sessionEntityId: source.sessionEntityId },
		properties: {
			...optional("sourceRun", source.properties["sourceRun"], sourceRunOf(source) !== null),
			...optional(
				"consumptionBasis",
				source.properties["consumptionBasis"],
				Schema.is(ConsumptionBasis)(source.properties["consumptionBasis"]),
			),
			...optional(
				"calendarDate",
				source.properties["calendarDate"],
				typeof source.properties["calendarDate"] === "string",
			),
			...inheritedDetails(source),
			...optional("dateUnknown", true, source.properties["dateUnknown"] === true),
		},
	});

const silentOf = (completion: undefined | FoldEvent) => {
	const silent = completion?.properties["completionSilent"];
	return typeof silent === "boolean" ? silent : undefined;
};

/**
 * Derives a subject's automatic completions from its history and its previous fold value. Progress
 * that reaches its total completes its item; complete coverage of an episodic subject's required
 * episodes completes the subject. The completion a progress source's projection records tells what
 * became of the one the fold wrote from it: a deleted completion stays suppressed, one edited while
 * its source is unchanged becomes explicit, keeping its order, and a changed source writes its
 * completion again. A stored coverage completion is restored at the first episode completion of a
 * cycle that holds its closing source and has completed as many episodes as it required, so a replay
 * of the fold's own output changes nothing. A new one needs a closing completion later than every
 * one the previous fold counted, or a subject that just became terminal: an inventory change alone
 * completes nothing.
 */
export const deriveHistory = Effect.fn("deriveHistory")(function* <E, R>(input: {
	readonly subject: HistorySubject;
	readonly previous: MediaFoldValue;
	/** Limits progress occurrences to those sourced by these events; the value then holds only them. */
	readonly scope?: ReadonlySet<string>;
	/**
	 * Judges no coverage, only recording the episode completions `fresh` events source, for a caller
	 * that has ruled out a coverage completion.
	 */
	readonly fresh?: ReadonlySet<string>;
	readonly events: ReadonlyArray<FoldEvent>;
	/**
	 * Gives an ID that merged or restored values hold what it now is, so a completion restored under its
	 * source's old ID answers to that source's key.
	 */
	readonly renameId?: (id: string) => string;
	readonly recorded: ReadonlyMap<string, ProgressCompletion>;
	readonly inventory: Effect.Effect<ReadonlyArray<string>, E, R>;
}) {
	const renameId = input.renameId ?? ((id: string) => id);
	/** What a source's projection records the fold wrote for this subject, or a subject merged into it. */
	const recordOf = (source: FoldEvent) => {
		const record = input.recorded.get(source.id);
		return record !== undefined && renameId(record.subject) === input.subject.id
			? record
			: undefined;
	};
	const inScope = (value: undefined | Occurrence) =>
		value !== undefined &&
		(input.scope === undefined ||
			(value.rule === "progress" && input.scope.has(value.sourceEventId)));
	const changes: Array<EventChange> = [];
	const sorted = [...input.events].sort(compareHistory);
	const previous = new Map(input.previous.occurrences.map((value) => [value.key, value]));
	const progress = sorted.filter(({ eventSchemaSlug }) => eventSchemaSlug === "progress");
	const progressIds = new Set(progress.map(({ id }) => id));
	const progressSourcesByOrder = new Map(
		progress.map((event) => [`${time(event.orderCreatedAt)}:${event.orderKey}~complete`, event.id]),
	);
	const outputs = new Map<string, FoldEvent>();
	for (const event of sorted) {
		const key = completionKeyOf(event);
		if (key !== undefined) {
			const renamed = renamedKey(key, renameId);
			const sourceId = progressSourceOf(renamed);
			// A restored active progress completion can still name its archived source ID.
			const restored =
				sourceId !== undefined && !progressIds.has(sourceId)
					? progressSourcesByOrder.get(`${time(event.orderCreatedAt)}:${event.orderKey}`)
					: undefined;
			outputs.set(restored === undefined ? renamed : `${progressKeyPrefix}${restored}`, event);
		}
	}
	const overridden = new Set<string>();
	const override = (occurrence: Occurrence, actual: FoldEvent) => {
		overridden.add(actual.id);
		outputs.delete(occurrence.key);
		previous.set(occurrence.key, { ...occurrence, written: null, status: "overridden" });
		changes.push(
			updateEventChange(EventId.make(actual.id), {
				properties: { set: {}, remove: ["completionKey", "completionSilent"] },
			}),
		);
	};
	for (const value of input.previous.occurrences) {
		if (!inScope(value) || value.status !== "active" || value.written === null) {
			continue;
		}
		const actual = outputs.get(value.key);
		if (actual === undefined) {
			previous.set(value.key, { ...value, written: null, status: "suppressed" });
		} else if (!jsonValueEquals(written(actual), value.written)) {
			override(value, actual);
		}
	}
	// A progress completion that differs from what its unchanged source writes was edited by a writer.
	for (const source of sorted) {
		const key = `${progressKeyPrefix}${source.id}`;
		const record = recordOf(source);
		const actual = outputs.get(key);
		if (
			source.eventSchemaSlug === "progress" &&
			record?.revision === source.revision &&
			actual !== undefined &&
			!previous.has(key) &&
			!jsonValueEquals(written(actual), progressCompletion(source, key, record.silent))
		) {
			override(
				{
					key,
					written: null,
					rule: "progress",
					status: "overridden",
					silent: record.silent,
					sourceEventId: source.id,
				},
				actual,
			);
		}
	}
	const history = sorted.map((event) => {
		if (!overridden.has(event.id)) {
			return event;
		}
		const { completionKey: _key, completionSilent: _silent, ...properties } = event.properties;
		return Object.assign({}, event, { properties });
	});
	const explicitCompletions = history.filter(isExplicitCompletion);

	const desired: Array<Desired> = [];

	const occurrences: Array<Occurrence> = [];
	const progressOccurrences: Array<Occurrence> = [];
	const progressFull: Array<FoldEvent> = [];
	const progressSources = new Map<string, FoldEvent>();
	for (const source of history) {
		if (source.eventSchemaSlug !== "progress") {
			continue;
		}
		const key = `${progressKeyPrefix}${source.id}`;
		const prior = previous.get(key);
		const actual = outputs.get(key);
		const positional = isPositional(source.entitySchemaSlug);
		const basis = Schema.decodeUnknownOption(ConsumptionBasis)(
			source.properties["consumptionBasis"],
		);
		const total = basis._tag === "Some" ? (basis.value.total ?? 0) : 0;
		const sourceRun = sourceRunOf(source);
		const blocked = explicitCompletions.some(
			(explicit) =>
				explicit.entityId === source.entityId &&
				sourceRunOf(explicit) === sourceRun &&
				(time(explicit.occurredAt) === time(source.occurredAt) ||
					((positional || sourceRun !== null) && compareHistory(explicit, source) > 0)),
		);
		const sameTime =
			positional &&
			prior === undefined &&
			actual === undefined &&
			progressFull.some(
				(other) =>
					other.entityId === source.entityId &&
					sourceRunOf(other) === sourceRun &&
					time(other.occurredAt) === time(source.occurredAt),
			);
		const full =
			progressReachesTotal(
				source.properties,
				basis._tag === "Some" ? basis.value : undefined,
				total,
			) &&
			!blocked &&
			!sameTime;
		if (!full) {
			continue;
		}
		progressFull.push(source);
		progressSources.set(key, source);
		const status = statusOf(prior);
		const record = recordOf(source);
		const occurrence: Occurrence = {
			key,
			written: null,
			rule: "progress",
			sourceEventId: source.id,
			silent: prior?.silent ?? record?.silent ?? silentOf(actual) ?? source.revision !== 0,
			status:
				status === "active" && actual === undefined && record !== undefined ? "suppressed" : status,
		};
		progressOccurrences.push(occurrence);
		if (occurrence.status === "active") {
			desired.push({
				occurrence,
				anchor: source,
				suffix: "complete",
				output: progressCompletion(source, key, occurrence.silent),
			});
		}
	}

	const progressOutputs = new Map(
		desired
			.filter(({ suffix }) => suffix === "complete")
			.map((value) => [value.occurrence.key, value]),
	);
	const effective = [
		...history.filter((event) => completionKeyOf(event) === undefined),
		...[...progressOutputs.values()].map((value): FoldEvent =>
			Object.assign({}, value.output, {
				revision: 0,
				eventSchemaSlug: "complete",
				entitySchemaSlug: value.anchor.entitySchemaSlug,
				id: outputs.get(value.occurrence.key)?.id ?? `virtual:${value.occurrence.key}`,
			}),
		),
	].sort(compareHistory);

	const sourceOf = (event: FoldEvent) => {
		const key = completionKeyOf(event);
		return key === undefined ? event : progressSources.get(key);
	};
	const isEpisodeCompletion = (event: FoldEvent) =>
		event.eventSchemaSlug === "complete" && event.entityId !== input.subject.id;
	let counted: undefined | HistoryPosition;
	let waiting = false;
	if (input.subject.episodic && input.fresh !== undefined) {
		for (const event of effective) {
			const source = sourceOf(event);
			if (isEpisodeCompletion(event) && source !== undefined && input.fresh.has(source.id)) {
				counted = latestPosition(counted, positionOf(source));
			}
		}
	} else if (input.subject.episodic) {
		let live: undefined | ReadonlyArray<string>;
		const used = new Set<string>();
		const frozen = input.previous.occurrences.filter(
			(value) => value.rule === "coverage" && value.covered !== undefined,
		);
		let coverage = new Map<
			string,
			{ readonly source: string; readonly dateUnknown: boolean; readonly consumedOn: string[] }
		>();
		const inCycle = (source: string) =>
			[...coverage.values()].some((value) => value.source === source);
		const becameTerminal = input.subject.terminal && input.previous.terminal !== true;
		for (const event of effective) {
			if (event.eventSchemaSlug !== "progress" && event.eventSchemaSlug !== "complete") {
				continue;
			}
			if (event.entityId === input.subject.id) {
				if (isExplicitCompletion(event)) {
					coverage = new Map();
				}
				continue;
			}
			if (event.eventSchemaSlug === "progress") {
				coverage.delete(event.entityId);
				continue;
			}
			const progressKey = completionKeyOf(event);
			const progressSource =
				progressKey === undefined ? undefined : progressSources.get(progressKey);
			const anchor = progressSource ?? event;
			const unseen =
				input.previous.counted === undefined || compareHistory(anchor, input.previous.counted) > 0;
			counted = latestPosition(counted, positionOf(anchor));
			coverage.set(event.entityId, {
				source: anchor.id,
				consumedOn: consumedOnOf(event),
				dateUnknown: event.properties["dateUnknown"] === true,
			});
			const restored = frozen.find(
				({ key, covered = 0, sourceEventId }) =>
					!used.has(key) && coverage.size >= covered && inCycle(sourceEventId),
			);
			const key = restored?.key ?? `coverage:${anchor.id}`;
			if (restored === undefined) {
				const required = (live ??= yield* input.inventory);
				if (
					required.length === 0 ||
					!required.every((episodeId) => coverage.has(episodeId)) ||
					!input.subject.terminal ||
					used.has(key) ||
					(!unseen && !becameTerminal)
				) {
					continue;
				}
			}
			const prior = previous.get(key);
			used.add(key);
			const entries = [...coverage].sort(([left], [right]) => compareCodeUnits(left, right));
			const consumedOn = mergeConsumedOn(...entries.map(([, item]) => item.consumedOn));
			const dateUnknown = entries.every(([, item]) => item.dateUnknown);
			const status = statusOf(prior);
			const silent = prior?.silent ?? anchor.revision !== 0;
			const completion = completionOutput({
				key,
				anchor,
				silent,
				closing: event,
				suffix: "parent",
				target: { entityId: input.subject.id, sessionEntityId: input.subject.id },
				properties: {
					consumptionBasis: { unit: "episodes" },
					...optional("consumedOn", consumedOn, consumedOn.length > 0),
					...optional("dateUnknown", true, dateUnknown),
					...optional(
						"calendarDate",
						event.properties["calendarDate"],
						!dateUnknown && typeof event.properties["calendarDate"] === "string",
					),
				},
			});
			const occurrence: Occurrence = {
				key,
				silent,
				status,
				rule: "coverage",
				sourceEventId: anchor.id,
				covered: restored?.covered ?? live?.length ?? 0,
				written: status === "active" ? completion : null,
			};
			occurrences.push(occurrence);
			if (status === "active") {
				desired.push({ anchor, occurrence, suffix: "parent", output: completion });
			}
			coverage = new Map();
		}
		waiting = frozen.some(({ key, sourceEventId }) => !used.has(key) && inCycle(sourceEventId));
	}

	const wanted = new Map(desired.map((value) => [value.occurrence.key, value]));
	for (const [key, actual] of outputs) {
		const source = progressSourceOf(key);
		// A coverage completion merged in from another title was never this fold's to remove.
		const owned =
			source === undefined
				? inScope(previous.get(key))
				: input.scope === undefined || input.scope.has(source);
		if (!wanted.has(key) && owned) {
			changes.push(deleteEventChange(EventId.make(actual.id)));
		}
	}
	for (const value of desired) {
		const actual = outputs.get(value.occurrence.key);
		const orderAfter = { suffix: value.suffix, eventId: EventId.make(value.anchor.id) };
		const { sessionEntityId } = value.output;
		const session = sessionEntityId === null ? null : EntityId.make(sessionEntityId);
		if (actual === undefined) {
			changes.push(
				createEventChange(`complete:${value.occurrence.key}`, {
					orderAfter,
					eventSchemaSlug: "complete",
					occurredAt: value.output.occurredAt,
					properties: value.output.properties,
					entity: existingEntity(EntityId.make(value.output.entityId)),
					...(session === null ? {} : { session: existingEntity(session) }),
				}),
			);
		} else if (!jsonValueEquals(written(actual), value.output)) {
			changes.push(
				updateEventChange(EventId.make(actual.id), {
					orderAfter,
					occurredAt: value.output.occurredAt,
					...(actual.entityId === value.output.entityId
						? {}
						: { entityId: EntityId.make(value.output.entityId) }),
					...(actual.sessionEntityId === sessionEntityId ? {} : { sessionEntityId: session }),
					properties: {
						set: value.output.properties,
						remove: Object.keys(actual.properties).filter(
							(key) => !Object.hasOwn(value.output.properties, key),
						),
					},
				}),
			);
		}
	}
	const present = new Set(history.map(({ id }) => id));
	const exceptions = progressOccurrences.filter(({ status }) => status !== "active");
	const derived = [...occurrences, ...progressOccurrences];
	const kept = [...previous.values()].flatMap((value): ReadonlyArray<Occurrence> => {
		if (
			!inScope(value) ||
			derived.some(({ key }) => key === value.key) ||
			!present.has(value.sourceEventId) ||
			(value.rule === "progress" && value.status !== "suppressed" && value.status !== "overridden")
		) {
			return [];
		}
		return [
			{ ...value, written: null, status: value.status === "active" ? "inactive" : value.status },
		];
	});
	return {
		changes,
		counted,
		history,
		boundaries: new Set(
			progressOccurrences.flatMap((value) =>
				value.status === "active" || value.status === "suppressed" ? [value.sourceEventId] : [],
			),
		),
		value: {
			occurrences: sortedOccurrences([...occurrences, ...exceptions, ...kept]),
			...(input.subject.episodic
				? {
						terminal: input.subject.terminal,
						...(waiting ? { waiting } : {}),
						...(counted ? { counted } : {}),
					}
				: {}),
		} satisfies MediaFoldValue,
		records: new Map(
			desired.flatMap(({ anchor, occurrence }) =>
				occurrence.rule === "progress"
					? [
							[
								anchor.id,
								{
									revision: anchor.revision,
									silent: occurrence.silent,
									subject: input.subject.id,
								} satisfies ProgressCompletion,
							] as const,
						]
					: [],
			),
		),
		automatic: new Map(
			desired.flatMap((value) => {
				const actual = outputs.get(value.occurrence.key);
				return actual !== undefined && jsonValueEquals(written(actual), value.output)
					? [
							[
								actual.id,
								{ rule: value.occurrence.rule, sourceEventId: value.occurrence.sourceEventId },
							] as const,
						]
					: [];
			}),
		),
	};
});
