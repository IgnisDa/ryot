import type { ListedEntity } from "@ryot-app/contract/modules/entities/schemas";
import { definitionOwnerPluginId } from "@ryot-app/contract/modules/plugins/references";
import { EntityId, EntitySchemaSlug } from "@ryot-app/contract/schema/brands";
import { JsonValue } from "@ryot-app/contract/schema/json";
import { Effect, Schema } from "effect";

import {
	type RecordedCommit,
	recordingChangeSets,
} from "#modules/changes/change-sets.test-support";
import type { Changes } from "#modules/changes/changes";
import { emptyCommitResult } from "#modules/changes/receipts";

type GlobalUpsert = NonNullable<Changes["globalEntities"]>[number];

/** The entity a population commit's upsert writes, under the commit's writer. */
export const upsertedFixture = (
	item: GlobalUpsert,
	{ command, options: { writer } }: RecordedCommit,
	id: EntityId = EntityId.make(`entity-${item.externalId}`),
): Effect.Effect<ListedEntity> =>
	Schema.decodeUnknownEffect(Schema.Record(Schema.String, JsonValue))(item.properties).pipe(
		Effect.orDie,
		Effect.map((properties) => ({
			id,
			properties,
			name: item.name,
			externalId: item.externalId,
			populatedAt: item.populatedAt,
			createdAt: command.occurredAt,
			updatedAt: command.occurredAt,
			providerId: item.provider?.providerId ?? null,
			entitySchemaSlug: EntitySchemaSlug.make(item.entitySchemaSlug),
			entitySchemaPluginId:
				writer.kind === "kernel" && writer.owner ? definitionOwnerPluginId(writer.owner) : null,
		})),
	);

export const populationCommitsLayer = (
	observe: (commit: RecordedCommit) => Effect.Effect<void>,
	entityOf: (
		item: GlobalUpsert,
		commit: RecordedCommit,
	) => Effect.Effect<ListedEntity> = upsertedFixture,
) =>
	recordingChangeSets((commit) =>
		Effect.gen(function* () {
			yield* observe(commit);
			return {
				...emptyCommitResult,
				entities: yield* Effect.forEach(commit.changes.globalEntities ?? [], (item) =>
					Effect.map(entityOf(item, commit), (entity) => ({
						entity,
						itemIdentity: item.itemIdentity ?? "",
					})),
				),
			};
		}),
	);
