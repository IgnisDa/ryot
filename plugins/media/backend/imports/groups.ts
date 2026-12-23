import type {
	ImportedMediaCopy,
	ImportEntityRef,
	ImportMediaEvent,
	MediaImportBatchEntityGroup,
} from "./schemas";

export type ImportMediaEntityGroupBuilder = {
	itemIndex: number;
	entityRef: ImportEntityRef;
	events: ImportMediaEvent[];
	monitored?: true | undefined;
	collectionMemberships: Array<{ collectionName: string }>;
	copies?: undefined | ReadonlyArray<typeof ImportedMediaCopy.Type>;
};

export const importEntityRefIdentifier = (ref: ImportEntityRef) =>
	ref.kind === "resolved" ? ref.externalId : ref.identifierValue;

export const importEntityRefKey = (ref: ImportEntityRef) =>
	ref.kind === "resolved"
		? `${ref.entitySchemaSlug}|${ref.providerSlug}|${ref.externalId}`
		: `${ref.entitySchemaSlug}|${ref.identifierType}|${ref.identifierValue}`;

/** The group with only the events to keep, or nothing when leaving events out emptied it. */
export const keepGroupEvents = (
	group: MediaImportBatchEntityGroup,
	keep: (event: MediaImportBatchEntityGroup["events"][number]) => boolean,
) => {
	const events = group.events.filter(keep);
	const emptied = group.events.length > 0 && events.length === 0;
	return emptied && !group.collectionMemberships.length && !group.copies?.length
		? []
		: [{ ...group, events }];
};

type PlaySpan = NonNullable<MediaImportBatchEntityGroup["events"][number]["unlessPlayedIn"]>;

export const playedIn = (times: undefined | readonly number[], span: PlaySpan) =>
	times?.some((at) => at >= span.startsAt && at < span.endsAt) ?? false;

/** Leaves one play of a title in each `unlessPlayedIn` span. */
export const onePlayPerSpan = (groups: readonly MediaImportBatchEntityGroup[]) => {
	const playedAt = new Map<string, readonly number[]>();
	return groups.flatMap((group) =>
		keepGroupEvents(group, ({ occurredAt, unlessPlayedIn }) => {
			if (unlessPlayedIn === undefined) {
				return true;
			}
			const key = importEntityRefKey(group.entityRef);
			const times = playedAt.get(key);
			if (playedIn(times, unlessPlayedIn)) {
				return false;
			}
			playedAt.set(key, [...(times ?? []), Date.parse(occurredAt)]);
			return true;
		}),
	);
};

export const getOrCreateMediaEntityGroup = (
	groupMap: Map<string, ImportMediaEntityGroupBuilder>,
	entityRef: ImportEntityRef,
	itemIndex: number,
) => {
	const key = importEntityRefKey(entityRef);
	let group = groupMap.get(key);
	if (!group) {
		group = { entityRef, itemIndex, events: [], collectionMemberships: [] };
		groupMap.set(key, group);
	}
	return group;
};
