import { ListedEntity } from "@ryot-io/contract/modules/entities/schemas";
import { EntityId } from "@ryot-io/contract/schema/brands";
import { Schema } from "effect";

const EntityReferenceSnapshot = Schema.Struct({
	id: EntityId,
	name: Schema.String,
	entitySchemaSlug: Schema.String,
});

type EntityReferenceSnapshot = typeof EntityReferenceSnapshot.Type;

const EntitySnapshotResult = Schema.Struct({ entity: ListedEntity });
export type EntitySnapshotResult = typeof EntitySnapshotResult.Type;
