import { ListedEntity } from "@ryot-io/contract/modules/entities/schemas";
import { Schema } from "effect";

const EntitySnapshotResult = Schema.Struct({ entity: ListedEntity });
export type EntitySnapshotResult = typeof EntitySnapshotResult.Type;
