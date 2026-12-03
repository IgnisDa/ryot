import { Result, Schema } from "effect";

import { RelationshipKey } from "../../schema/brands";
import { JsonValue } from "../../schema/json";
import { strictStruct } from "../../schema/utils";
import {
	DeclarationReference,
	DefinitionOwner,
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

const restoredProvider = Schema.NullOr(
	strictStruct({ pluginKey: Schema.String, providerSlug: Schema.String }),
);

const providerIdentity = strictStruct({
	pluginKey: Schema.String,
	providerSlug: Schema.String,
	kind: Schema.Literal("provider"),
});

const bootstrapIdentity = strictStruct({
	pluginKey: Schema.String,
	externalId: Schema.String,
	entitySchemaSlug: Schema.String,
	kind: Schema.Literal("bootstrap"),
});

const restoredTranslation = strictStruct({
	language: Schema.String,
	createdAt: DataRecordTimestamp,
	updatedAt: DataRecordTimestamp,
	name: Schema.NullOr(Schema.String),
	properties: Schema.NullOr(DataRecordProperties),
	populatedAt: Schema.NullOr(DataRecordTimestamp),
});

/**
 * A data record's `restore` fields carry what only a backup restores; a data document refuses them.
 * In a backup, schema owners name the archive's plugin keys rather than installed plugins.
 */
export const DataEntityRecord = Schema.Union([
	strictStruct({
		...entityDataFields,
		...entityReferenceFields,
		kind: Schema.Literal("custom"),
		restore: Schema.optionalKey(
			strictStruct({
				provider: restoredProvider,
				createdAt: DataRecordTimestamp,
				updatedAt: DataRecordTimestamp,
				externalId: Schema.NullOr(Schema.String),
				populatedAt: Schema.NullOr(DataRecordTimestamp),
				dependency: Schema.optionalKey(
					strictStruct({
						kind: Schema.Literal("snapshot"),
						translations: Schema.Array(restoredTranslation),
						identity: Schema.Union([
							strictStruct({ kind: Schema.Literal("unmanaged") }),
							providerIdentity,
							bootstrapIdentity,
						]),
					}),
				),
			}),
		),
	}),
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
	strictStruct({
		...entityReferenceFields,
		name: entityDataFields.name,
		kind: Schema.Literal("reference"),
		restore: strictStruct({
			externalId: Schema.String,
			provider: restoredProvider,
			dependency: Schema.Union([
				strictStruct({ identity: providerIdentity, kind: Schema.Literal("provider-reference") }),
				strictStruct({ identity: bootstrapIdentity, kind: Schema.Literal("bootstrap-reference") }),
			]),
		}),
	}),
]);

export const DataRelationshipRecord = strictStruct({
	...relationshipDataFields,
	key: Schema.NonEmptyString,
	sourceEntityKey: Schema.NonEmptyString,
	targetEntityKey: Schema.NonEmptyString,
	restore: Schema.optionalKey(
		strictStruct({ createdAt: DataRecordTimestamp, scope: Schema.Literals(["global", "user"]) }),
	),
});

export const DataEventRecord = strictStruct({
	...eventDataFields,
	key: Schema.NonEmptyString,
	entityKey: Schema.NonEmptyString,
	sessionEntityKey: Schema.optional(Schema.NonEmptyString),
	restore: Schema.optionalKey(
		strictStruct({
			owner: DefinitionOwner,
			orderKey: Schema.String,
			createdAt: DataRecordTimestamp,
			updatedAt: DataRecordTimestamp,
			orderCreatedAt: DataRecordTimestamp,
		}),
	),
});

const withoutRestore = Schema.makeFilter((record: object) => !("restore" in record));

export const DataDocumentEntityRecord = DataEntityRecord.pipe(
	Schema.refine(
		(record): record is Exclude<DataEntityRecord, { readonly kind: "reference" }> =>
			record.kind !== "reference" && !("restore" in record),
	),
);

export const DataDocumentRelationshipRecord = DataRelationshipRecord.pipe(
	Schema.check(withoutRestore),
);

export const DataDocumentEventRecord = DataEventRecord.pipe(Schema.check(withoutRestore));

/**
 * One line of a data document prepared for its run, in the order the run writes it: a record that
 * failed validation, or a record whose reference fields name document keys as `{ runKey }`. An event
 * carries the owner of its entity's schema.
 */
export const DataRecordEntry = Schema.Union([
	strictStruct({
		key: Schema.NonEmptyString,
		kind: Schema.Literal("failure"),
		recordKind: Schema.Literals(["entity", "relationship", "event"]),
	}),
	strictStruct({ kind: Schema.Literal("entity"), record: DataDocumentEntityRecord }),
	strictStruct({ kind: Schema.Literal("relationship"), record: DataDocumentRelationshipRecord }),
	strictStruct({
		owner: DefinitionOwner,
		kind: Schema.Literal("event"),
		record: DataDocumentEventRecord,
	}),
]);

export type DataEventRecord = typeof DataEventRecord.Type;
export type DataRecordEntry = typeof DataRecordEntry.Type;
export type DataEntityRecord = typeof DataEntityRecord.Type;
export type DataRelationshipRecord = typeof DataRelationshipRecord.Type;
