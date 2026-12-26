import { Message } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import { strictStruct } from "../../../schema/utils";
import { AuthoredProviderLibraryMembership } from "../../entity-providers/schemas";
import { AuthoredEntitySchemaBrowse } from "../../filters/browse";
import { PluginEventGroup } from "../event-groups";
import { ManifestText } from "../manifest-text";
import { AuthoredEventSchemaReference, AuthoredRelationshipSchemaReference } from "../references";
import { EventHistory } from "./event-history";
import { pluginManifestSlug } from "./primitives";
import { PluginProjection, PluginRelationshipProjection } from "./projections";
import { PluginPropertySchema } from "./property-schemas";

export const PluginEventSchema = strictStruct({
	name: ManifestText,
	slug: pluginManifestSlug,
	propertiesSchema: PluginPropertySchema,
	history: Schema.optional(EventHistory),
	eventGroup: Schema.optional(PluginEventGroup),
	projection: Schema.optional(PluginProjection),
});

export type PluginEventSchema = Schema.Schema.Type<typeof PluginEventSchema>;

export const PluginEntityUserStatePolicy = strictStruct({
	deniedOperations: Schema.Array(Schema.Literals(["clear", "merge"])),
	relationships: Schema.optional(Schema.Array(AuthoredRelationshipSchemaReference)),
	evidence: Schema.optional(
		Schema.Array(
			strictStruct({
				subjectProperty: Schema.NonEmptyString,
				eventSchema: AuthoredEventSchemaReference,
				transient: Schema.optional(Schema.Boolean),
			}),
		),
	),
	children: Schema.optional(
		Schema.Array(
			strictStruct({
				entitySchemaSlug: pluginManifestSlug,
				matchName: Schema.optional(Schema.Boolean),
				path: Schema.NonEmptyArray(pluginManifestSlug),
				identityProperties: Schema.NonEmptyArray(Schema.NonEmptyString),
			}),
		),
	),
});

export type PluginEntityUserStatePolicy = Schema.Schema.Type<typeof PluginEntityUserStatePolicy>;

const entityEditor = <Text extends Schema.Top>(text: Text) =>
	strictStruct({
		/** Title of the form for a new entity, such as "New plant". */
		createTitle: Schema.optionalKey(text),
		deletable: Schema.optional(Schema.Boolean),
		/** Fields the form shows first, in this order. */
		leadingFields: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
		/** Fields only a provider fills in, which the form leaves out and a save keeps. */
		providerFields: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
		relationships: Schema.Array(
			strictStruct({
				slug: Schema.NonEmptyString,
				/** What the form calls these links, where the relationship's own name says too little. */
				name: Schema.optionalKey(text),
				/** Puts the links right after the name, before every field. */
				leading: Schema.optionalKey(Schema.Boolean),
				direction: Schema.Literals(["outgoing", "incoming", "parent"]),
			}),
		),
	});

export const PluginEntityEditor = entityEditor(ManifestText);

export type PluginEntityEditor = Schema.Schema.Type<typeof PluginEntityEditor>;

export const EntityEditorDeclaration = entityEditor(Message);

export type EntityEditorDeclaration = Schema.Schema.Type<typeof EntityEditorDeclaration>;

/**
 * Content an app-store client may not show. An entity whose boolean `property` is true reaches such a
 * client with only `retainedProperties`, no name or artwork, and `label` as its restriction.
 */
const entityRestriction = <Text extends Schema.Top>(label: Text) =>
	strictStruct({
		label,
		property: Schema.NonEmptyString,
		retainedProperties: Schema.optional(Schema.Array(Schema.NonEmptyString)),
		hiddenEventProperties: Schema.optional(Schema.Array(Schema.NonEmptyString)),
	});

export const PluginEntityRestriction = entityRestriction(ManifestText);

export type PluginEntityRestriction = Schema.Schema.Type<typeof PluginEntityRestriction>;

export const EntityRestriction = entityRestriction(Message);

export type EntityRestriction = Schema.Schema.Type<typeof EntityRestriction>;

/** The shape artwork is shown in; portrait when undeclared. A logo is shown whole on a light square. */
export const EntityArtworkShape = Schema.Literals(["logo", "wide", "square", "portrait"]);

export type EntityArtworkShape = typeof EntityArtworkShape.Type;

const PluginEntitySchemaFields = {
	name: ManifestText,
	icon: Schema.String,
	slug: pluginManifestSlug,
	propertiesSchema: PluginPropertySchema,
	editor: Schema.optional(PluginEntityEditor),
	eventSchemas: Schema.Array(PluginEventSchema),
	artworkShape: Schema.optional(EntityArtworkShape),
	browse: Schema.optional(AuthoredEntitySchemaBrowse),
	restriction: Schema.optional(PluginEntityRestriction),
	userState: Schema.optional(PluginEntityUserStatePolicy),
	library: Schema.optional(AuthoredProviderLibraryMembership),
	occursAtProperties: Schema.optional(Schema.Array(Schema.String)),
	mergeIdentityProperties: Schema.optional(Schema.Array(Schema.String)),
	refreshIntervalDays: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
};

export const PluginEntitySchema = strictStruct(PluginEntitySchemaFields);

export type PluginEntitySchema = Schema.Schema.Type<typeof PluginEntitySchema>;

export const PluginRelationshipUserWritePolicy = Schema.Literal("source-owner");

export type PluginRelationshipUserWritePolicy = Schema.Schema.Type<
	typeof PluginRelationshipUserWritePolicy
>;

export const PluginRelationshipRetention = Schema.Literals(["root", "composition"]);

export type PluginRelationshipRetention = Schema.Schema.Type<typeof PluginRelationshipRetention>;

export const PluginRelationshipSchema = strictStruct({
	name: ManifestText,
	slug: pluginManifestSlug,
	propertiesSchema: PluginPropertySchema,
	keyed: Schema.optional(Schema.Literal(true)),
	sourceEntitySchemaSlug: Schema.NullOr(Schema.String),
	targetEntitySchemaSlug: Schema.NullOr(Schema.String),
	retention: Schema.optional(PluginRelationshipRetention),
	projection: Schema.optional(PluginRelationshipProjection),
	userWritePolicy: Schema.optional(PluginRelationshipUserWritePolicy),
});

export type PluginRelationshipSchema = Schema.Schema.Type<typeof PluginRelationshipSchema>;

export const PluginMembership = strictStruct({
	slug: pluginManifestSlug,
	relationshipSchemaSlug: pluginManifestSlug,
	targetEntitySchemaSlug: pluginManifestSlug,
	silentEventProperty: Schema.optional(Schema.String),
	recordEventSchemaSlug: Schema.optional(pluginManifestSlug),
	memberEntitySchemaSlugs: Schema.Array(pluginManifestSlug).pipe(
		Schema.check(Schema.isMinLength(1)),
	),
	join: strictStruct({
		events: Schema.Boolean,
		providerImport: Schema.Boolean,
		kernelCollectionAdd: Schema.Boolean,
		entityCreate: Schema.Array(pluginManifestSlug),
	}),
});

export type PluginMembership = Schema.Schema.Type<typeof PluginMembership>;
