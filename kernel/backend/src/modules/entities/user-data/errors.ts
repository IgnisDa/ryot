import { EntityId } from "@ryot-io/contract/schema/brands";
import { Schema } from "effect";

const EntityUserDataBadRequestReason = Schema.Union([
	Schema.Struct({ code: Schema.Literal("same-entity-merge") }),
	Schema.Struct({ code: Schema.Literal("entity-schema-mismatch") }),
	Schema.Struct({ code: Schema.Literal("relationship-merge-failed") }),
	Schema.Struct({ code: Schema.Literal("state-conflict") }),
	Schema.Struct({
		entityIds: Schema.Array(EntityId),
		code: Schema.Literal("child-mapping-conflict"),
	}),
	Schema.Struct({ property: Schema.String, code: Schema.Literal("identity-property-mismatch") }),
	Schema.Struct({
		code: Schema.Literal("required-field"),
		field: Schema.Literals(["entityId", "mergeFrom", "mergeInto"]),
	}),
	Schema.Struct({
		code: Schema.Literal("operation-denied"),
		operation: Schema.Literals(["clear", "merge"]),
	}),
]);

const EntityUserDataNotFoundReason = Schema.Union([
	Schema.Struct({
		code: Schema.Literal("entity-not-found"),
		entityIds: Schema.NonEmptyArray(EntityId),
	}),
]);

export class EntityUserDataNotFound extends Schema.TaggedError<
	EntityUserDataNotFound,
	{ readonly brand: unique symbol }
>()("EntityUserDataNotFound", { reason: EntityUserDataNotFoundReason }) {}

export class EntityUserDataBadRequest extends Schema.TaggedError<
	EntityUserDataBadRequest,
	{ readonly brand: unique symbol }
>()("EntityUserDataBadRequest", { reason: EntityUserDataBadRequestReason }) {}
