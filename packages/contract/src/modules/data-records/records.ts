import { Result, Schema } from "effect";

import { RelationshipKey } from "../../schema/brands";
import { JsonValue } from "../../schema/json";
import { strictStruct } from "../../schema/utils";
import {
	DeclarationReference,
	EntitySchemaReference,
	RelationshipSchemaReference,
} from "../plugins/references";

export const DataRecordProperties = Schema.Record(Schema.String, JsonValue);

export const DataRecordTimestamp = Schema.String.pipe(
	Schema.check(
		Schema.makeFilter((value) =>
			Result.isSuccess(Schema.decodeResult(Schema.DateTimeUtcFromString)(value)),
		),
	),
);

export const entityDataFields = {
	name: Schema.String,
	properties: DataRecordProperties,
	entitySchema: EntitySchemaReference,
};

export const relationshipDataFields = {
	properties: DataRecordProperties,
	relationshipSchema: RelationshipSchemaReference,
	identityKey: Schema.optionalKey(RelationshipKey),
};

export const eventDataFields = {
	eventSchemaSlug: Schema.String,
	occurredAt: DataRecordTimestamp,
	properties: DataRecordProperties,
};

const entityReferenceFields = { key: Schema.NonEmptyString, entitySchema: EntitySchemaReference };

export const DataEntityRecord = Schema.Union([
	strictStruct({ ...entityDataFields, ...entityReferenceFields, kind: Schema.Literal("custom") }),
	strictStruct({
		...entityReferenceFields,
		entityId: Schema.NonEmptyString,
		kind: Schema.Literal("existing"),
	}),
	strictStruct({
		...entityReferenceFields,
		value: Schema.NonEmptyString,
		provider: DeclarationReference,
		kind: Schema.Literal("provider"),
		identifierType: Schema.NonEmptyString,
	}),
]);

export const DataRelationshipRecord = strictStruct({
	...relationshipDataFields,
	key: Schema.NonEmptyString,
	sourceEntityKey: Schema.NonEmptyString,
	targetEntityKey: Schema.NonEmptyString,
});

export const DataEventRecord = strictStruct({
	...eventDataFields,
	key: Schema.NonEmptyString,
	entityKey: Schema.NonEmptyString,
	sessionEntityKey: Schema.optional(Schema.NonEmptyString),
});

export type DataEventRecord = typeof DataEventRecord.Type;
export type DataEntityRecord = typeof DataEntityRecord.Type;
export type DataRelationshipRecord = typeof DataRelationshipRecord.Type;
