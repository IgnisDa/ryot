import type { CommittedChanges } from "@ryot-io/contract/modules/changes/change-set";
import type { ListedEntity } from "@ryot-io/contract/modules/entities/schemas";
import type {
	ClearEntityUserDataResponse,
	MergeEntityUserDataResponse,
} from "@ryot-io/contract/modules/entity-user-data/schemas";
import {
	CreateEventsResponse,
	type EventCreateItemOutcome,
} from "@ryot-io/contract/modules/events/schemas";
import { EntityId, RelationshipId } from "@ryot-io/contract/schema/brands";
import { Effect, Schema } from "effect";

import type { LifecyclePlan } from "#modules/automations/lifecycle/planning";
import type { SchemaDataImpact } from "#modules/plugins/packages/schema-evolution";
import type { RelationshipWriteResult } from "#modules/relationships/mutation-support";

import { toCreateEventsResponse } from "./outcomes";

/**
 * What a commit wrote; `outcomes` lists every event create by position in independent-items mode,
 * `cleared` and `merged` each entity data clear and merge in order, `relationships` each user
 * relationship change, `entities` each saved root entity, entity create, update, reference and global
 * upsert, and `signals` each planned signal, under its item identity, `deleted` every deleted
 * entity, and `retired` each retirement impact with the rows it deleted or rewrote, when any.
 */
export type CommitResult = {
	readonly committed: CommittedChanges;
	readonly deleted: ReadonlyArray<EntityId>;
	readonly outcomes: ReadonlyArray<EventCreateItemOutcome>;
	readonly merged: ReadonlyArray<MergeEntityUserDataResponse>;
	readonly cleared: ReadonlyArray<ClearEntityUserDataResponse>;
	readonly retired: ReadonlyArray<{ readonly count: number; readonly impact: SchemaDataImpact }>;
	readonly signals: ReadonlyArray<{ readonly plan: LifecyclePlan; readonly itemIdentity: string }>;
	readonly relationships: ReadonlyArray<
		RelationshipWriteResult & { readonly itemIdentity: string }
	>;
	readonly entities: ReadonlyArray<{
		readonly itemIdentity: string;
		readonly entity: ListedEntity;
	}>;
};

export const emptyCommitResult: CommitResult = {
	merged: [],
	signals: [],
	cleared: [],
	deleted: [],
	retired: [],
	entities: [],
	outcomes: [],
	relationships: [],
	committed: { events: [] },
};

export const savedEntity = (result: CommitResult) => {
	const [saved] = result.entities;
	return saved ? Effect.succeed(saved.entity) : Effect.die("A commit saved no entity");
};

/** What an import item's commit records: its event outcomes and the IDs of what it saved. */
export const ImportItemCommitted = Schema.Struct({
	events: CreateEventsResponse,
	entities: Schema.Array(Schema.Struct({ entityId: EntityId, itemIdentity: Schema.String })),
	relationships: Schema.Array(
		Schema.Struct({ itemIdentity: Schema.String, relationshipId: Schema.NullOr(RelationshipId) }),
	),
});
export type ImportItemCommitted = typeof ImportItemCommitted.Type;

export const importItemCommitted = (result: CommitResult): ImportItemCommitted => ({
	events: toCreateEventsResponse(result.outcomes),
	entities: result.entities.map(({ entity, itemIdentity }) => ({
		itemIdentity,
		entityId: entity.id,
	})),
	relationships: result.relationships.map(({ itemIdentity, relationship }) => ({
		itemIdentity,
		relationshipId: relationship?.id ?? null,
	})),
});
