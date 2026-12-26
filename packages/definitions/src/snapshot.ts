import { ProviderLibraryMembership } from "@ryot-io/contract/modules/entity-providers/schemas";
import { EntitySchemaBrowse } from "@ryot-io/contract/modules/filters/browse";
import {
	PluginEventGroup,
	pluginEventGroupIssue,
} from "@ryot-io/contract/modules/plugins/event-groups";
import { ManifestText } from "@ryot-io/contract/modules/plugins/manifest-text";
import {
	EntityArtworkShape,
	EntityEditorDeclaration,
	EntityRestriction,
	PluginEntityUserStatePolicy,
	PluginRelationshipRetention,
	PluginRelationshipUserWritePolicy,
} from "@ryot-io/contract/modules/plugins/manifest/entity-schemas";
import { EventHistory } from "@ryot-io/contract/modules/plugins/manifest/event-history";
import { PluginProjectionKeys } from "@ryot-io/contract/modules/plugins/manifest/projections";
import { PluginSignalAudiencePolicy } from "@ryot-io/contract/modules/plugins/manifest/signals";
import {
	type DeclarationReference,
	definitionKey,
	DefinitionOwner,
	definitionOwner,
	type EventSchemaReference,
} from "@ryot-io/contract/modules/plugins/references";
import { relationshipEnds } from "@ryot-io/contract/modules/relationships/orientation";
import { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import {
	CountText,
	RowSourcePrecision,
	RowSourceQuery,
	RowText,
} from "@ryot-io/contract/modules/ryotql/row-source";
import {
	SavedViewRenderer,
	SavedViewSelection,
	SavedViewSubject,
} from "@ryot-io/contract/modules/saved-views/schemas";
import { JsonValue } from "@ryot-io/contract/schema/json";
import {
	PropertySchema,
	type PropertyValidationError,
} from "@ryot-io/contract/schema/property-schema";
import { validatePropertySchemaDefinition } from "@ryot-io/contract/schema/property-schema-definition";
import { formatPropertyIssues } from "@ryot-io/contract/schema/property-validation";
import { parsePropertyValues } from "@ryot-io/contract/schema/property-values";
import { browseConsistencyIssue, browseIssue } from "@ryot-io/ryotql-recipes/browse-validation";
import { Effect, Schema } from "effect";

import { calendarSourceIssue } from "./row-source-validation";
import {
	savedViewDefinitionIssue,
	type SavedViewIssue,
	savedViewIssueMessage,
} from "./saved-views";

const pluginIdField = { pluginId: Schema.NullOr(Schema.String) };

export const DefinitionProjection = Schema.Struct({ propertiesSchema: PropertySchema });
export type DefinitionProjection = typeof DefinitionProjection.Type;

export const DefinitionRelationshipProjection = Schema.Struct({
	propertiesSchema: PropertySchema,
	keys: Schema.optional(PluginProjectionKeys),
});
export type DefinitionRelationshipProjection = typeof DefinitionRelationshipProjection.Type;

export const EventSchemaDefinition = Schema.Struct({
	...pluginIdField,
	name: ManifestText,
	slug: Schema.String,
	propertiesSchema: PropertySchema,
	history: Schema.optional(EventHistory),
	eventGroup: Schema.optional(PluginEventGroup),
	projection: Schema.optional(DefinitionProjection),
});

export type EventSchemaDefinition = typeof EventSchemaDefinition.Type;

const EntitySchemaDefinition = Schema.Struct({
	...pluginIdField,
	name: ManifestText,
	icon: Schema.String,
	slug: Schema.String,
	propertiesSchema: PropertySchema,
	browse: Schema.optional(EntitySchemaBrowse),
	restriction: Schema.optional(EntityRestriction),
	editor: Schema.optional(EntityEditorDeclaration),
	refreshIntervalDays: Schema.optional(Schema.Int),
	artworkShape: Schema.optional(EntityArtworkShape),
	eventSchemas: Schema.Array(EventSchemaDefinition),
	library: Schema.optional(ProviderLibraryMembership),
	mergeIdentityProperties: Schema.Array(Schema.String),
	userState: Schema.optional(PluginEntityUserStatePolicy),
	occursAtProperties: Schema.optional(Schema.Array(Schema.String)),
});

type EntitySchemaDefinition = typeof EntitySchemaDefinition.Type;

export const RelationshipSchemaDefinition = Schema.Struct({
	keyed: Schema.optional(Schema.Literal(true)),
	...pluginIdField,
	name: ManifestText,
	slug: Schema.String,
	propertiesSchema: PropertySchema,
	sourceEntitySchemaSlug: Schema.NullOr(Schema.String),
	targetEntitySchemaSlug: Schema.NullOr(Schema.String),
	retention: Schema.optional(PluginRelationshipRetention),
	projection: Schema.optional(DefinitionRelationshipProjection),
	userWritePolicy: Schema.optional(PluginRelationshipUserWritePolicy),
});

export type RelationshipSchemaDefinition = typeof RelationshipSchemaDefinition.Type;

export const SignalSchemaDefinition = Schema.Struct({
	...pluginIdField,
	name: ManifestText,
	slug: Schema.String,
	propertiesSchema: PropertySchema,
	notificationHookSlug: Schema.String,
	audiencePolicy: PluginSignalAudiencePolicy,
	catalogState: Schema.Literals(["active", "hidden"]),
});

export type SignalSchemaDefinition = typeof SignalSchemaDefinition.Type;

export const SavedViewDefinition = Schema.Struct({
	...SavedViewSelection,
	...pluginIdField,
	name: ManifestText,
	icon: Schema.String,
	slug: Schema.String,
	sortOrder: Schema.Finite,
	renderer: SavedViewRenderer,
	dataSources: Schema.NullOr(RyotQLDocument),
	settings: Schema.Record(Schema.String, JsonValue),
});

export type SavedViewDefinition = typeof SavedViewDefinition.Type;

export const CalendarSourceDefinition = Schema.Struct({
	name: ManifestText,
	icon: Schema.String,
	slug: Schema.String,
	query: RowSourceQuery,
	startAt: Schema.String,
	pluginId: Schema.String,
	subject: SavedViewSubject,
	precision: RowSourcePrecision,
	caption: Schema.NullOr(RowText),
	art: Schema.NullOr(Schema.String),
	done: Schema.NullOr(Schema.String),
	together: Schema.NullOr(CountText),
	opens: Schema.NullOr(Schema.String),
	instantAt: Schema.optional(Schema.String),
});

export type CalendarSourceDefinition = typeof CalendarSourceDefinition.Type;

export const DefinitionSource = Schema.Struct({
	savedViews: Schema.Array(SavedViewDefinition),
	signalSchemas: Schema.Array(SignalSchemaDefinition),
	calendarSources: Schema.Array(CalendarSourceDefinition),
	relationshipSchemas: Schema.Array(RelationshipSchemaDefinition),
	entitySchemas: Schema.Array(
		Schema.Struct({
			...EntitySchemaDefinition.fields,
			mergeIdentityProperties: Schema.optional(Schema.Array(Schema.String)),
		}),
	),
});

export type DefinitionSource = typeof DefinitionSource.Type;

export const EntitySchemaSnapshot = Schema.Struct({
	...EntitySchemaDefinition.fields,
	eventSchemas: Schema.Record(Schema.String, EventSchemaDefinition),
});

export type EntitySchemaSnapshot = typeof EntitySchemaSnapshot.Type;

export const DefinitionSnapshot = Schema.Struct({
	savedViews: Schema.Record(Schema.String, SavedViewDefinition),
	entitySchemas: Schema.Record(Schema.String, EntitySchemaSnapshot),
	signalSchemas: Schema.Record(Schema.String, SignalSchemaDefinition),
	calendarSources: Schema.Record(Schema.String, CalendarSourceDefinition),
	relationshipSchemas: Schema.Record(Schema.String, RelationshipSchemaDefinition),
});

export type DefinitionSnapshot = typeof DefinitionSnapshot.Type;

export const EntityRelationshipDefinitions = Schema.Struct({
	relationshipSchemas: DefinitionSnapshot.fields.relationshipSchemas,
	entitySchemas: Schema.Record(
		Schema.String,
		Schema.Struct({
			slug: EntitySchemaDefinition.fields.slug,
			pluginId: EntitySchemaDefinition.fields.pluginId,
		}),
	),
});

export type EntityRelationshipDefinitions = typeof EntityRelationshipDefinitions.Type;

export class DefinitionNotFound extends Schema.TaggedError<
	DefinitionNotFound,
	{ readonly brand: unique symbol }
>()("DefinitionNotFound", { kind: Schema.String, slug: Schema.String, owner: DefinitionOwner }) {}

const deepFreeze = <Value>(value: Value): Value => {
	if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
		return value;
	}
	for (const child of Object.values(value)) {
		deepFreeze(child);
	}
	return Object.freeze(value);
};

const definitionLabels = {
	entity: "entity schema",
	signal: "signal schema",
	"saved-view": "saved view",
	relationship: "relationship schema",
	"calendar-source": "calendar source",
} as const;

export type DefinitionKind = keyof typeof definitionLabels;

export const definitionRecord = <
	Definition extends { readonly slug: string; readonly pluginId: null | string },
>(
	kind: DefinitionKind,
	definitions: ReadonlyArray<Definition>,
) => {
	const record: Record<string, Definition> = {};
	for (const definition of definitions) {
		if (definition.slug.includes("/")) {
			throw new Error(`${definitionLabels[kind]} slug cannot contain '/': ${definition.slug}`);
		}
		const key = definitionKey(kind, definitionOwner(definition.pluginId), definition.slug);
		if (Object.hasOwn(record, key)) {
			throw new Error(`Duplicate ${definitionLabels[kind]} slug: ${definition.slug}`);
		}
		record[key] = definition;
	}
	return record;
};

const assertUniqueEventSlugs = (
	entitySchemaSlug: string,
	eventSchemas: ReadonlyArray<{ readonly slug: string }>,
) => {
	const slugs = new Set<string>();
	for (const { slug } of eventSchemas) {
		if (slug.includes("/")) {
			throw new Error(`event schema for ${entitySchemaSlug} slug cannot contain '/': ${slug}`);
		}
		if (slugs.has(slug)) {
			throw new Error(`Duplicate event schema for ${entitySchemaSlug} slug: ${slug}`);
		}
		slugs.add(slug);
	}
};

const assertSchemaDefinition = (
	kind: string,
	slug: string,
	schema: PropertySchema,
	options?: Parameters<typeof validatePropertySchemaDefinition>[1],
) => {
	const issues = validatePropertySchemaDefinition(schema, options);
	if (issues.length > 0) {
		throw new Error(`Invalid ${kind} properties schema ${slug}: ${formatPropertyIssues(issues)}`);
	}
};

const validateDefinitionSource = (
	source: DefinitionSource,
	entitySchemas: Record<string, unknown>,
	relationshipSchemas: Record<string, unknown>,
	validates: (pluginId: null | string) => boolean,
	savedViewIssue: (view: SavedViewDefinition) => undefined | SavedViewIssue,
) => {
	for (const savedView of source.savedViews) {
		const issue = savedViewIssue(savedView);
		if (issue) {
			throw new Error(`Invalid saved view ${savedView.slug}: ${savedViewIssueMessage(issue)}`);
		}
	}
	for (const calendarSource of source.calendarSources) {
		if (!validates(calendarSource.pluginId)) {
			continue;
		}
		const issue = calendarSourceIssue(calendarSource);
		if (issue) {
			throw new Error(`Invalid calendar source ${calendarSource.slug}: ${issue}`);
		}
	}

	const browseConsistency = browseConsistencyIssue(source.entitySchemas);
	if (browseConsistency) {
		throw new Error(browseConsistency);
	}
	for (const entitySchema of source.entitySchemas) {
		if (!validates(entitySchema.pluginId)) {
			continue;
		}
		assertSchemaDefinition("entity", entitySchema.slug, entitySchema.propertiesSchema);
		const browse = entitySchema.browse && browseIssue(entitySchema.browse);
		if (browse) {
			throw new Error(`Entity schema ${entitySchema.slug} ${browse}`);
		}
		const mergeIdentityProperties = entitySchema.mergeIdentityProperties ?? [];
		const uniqueMergeIdentityProperties = new Set(mergeIdentityProperties);
		if (mergeIdentityProperties.some((property) => property.length === 0)) {
			throw new Error(
				`Entity schema ${entitySchema.slug} merge identity property names cannot be empty`,
			);
		}
		if (uniqueMergeIdentityProperties.size !== mergeIdentityProperties.length) {
			throw new Error(`Entity schema ${entitySchema.slug} has duplicate merge identity properties`);
		}
		for (const property of mergeIdentityProperties) {
			if (!Object.hasOwn(entitySchema.propertiesSchema.fields, property)) {
				throw new Error(
					`Entity schema ${entitySchema.slug} merge identity property '${property}' is not defined in its properties schema`,
				);
			}
		}
		const occursAtProperties = entitySchema.occursAtProperties ?? [];
		if (entitySchema.occursAtProperties?.length === 0) {
			throw new Error(`Entity schema ${entitySchema.slug} declares no occursAt properties`);
		}
		if (new Set(occursAtProperties).size !== occursAtProperties.length) {
			throw new Error(`Entity schema ${entitySchema.slug} has duplicate occursAt properties`);
		}
		for (const occursAt of occursAtProperties) {
			const type = entitySchema.propertiesSchema.fields[occursAt]?.type;
			if (type !== "date" && type !== "datetime" && type !== "string") {
				throw new Error(
					`Entity schema ${entitySchema.slug} occursAt property '${occursAt}' must be a declared date, datetime or string property`,
				);
			}
		}
		for (const declared of entitySchema.editor?.relationships ?? []) {
			const relationship = source.relationshipSchemas.find(
				(candidate) =>
					candidate.slug === declared.slug && candidate.pluginId === entitySchema.pluginId,
			);
			if (
				relationship?.[`${relationshipEnds(declared.direction).anchor}EntitySchemaSlug`] !==
				entitySchema.slug
			) {
				throw new Error(
					`Entity schema ${entitySchema.slug} editor relationship ${declared.slug} must be an owned relationship at it`,
				);
			}
		}
		for (const child of entitySchema.userState?.children ?? []) {
			let parent = entitySchema.slug;
			for (const slug of child.path) {
				const relationship = source.relationshipSchemas.find(
					(candidate) => candidate.pluginId === entitySchema.pluginId && candidate.slug === slug,
				);
				if (
					relationship?.sourceEntitySchemaSlug !== parent ||
					relationship.targetEntitySchemaSlug === null
				) {
					throw new Error(
						`Entity schema ${entitySchema.slug} user-state path ${slug} must follow owned outgoing relationships`,
					);
				}
				parent = relationship.targetEntitySchemaSlug;
			}
			const target = source.entitySchemas.find(
				(candidate) =>
					candidate.pluginId === entitySchema.pluginId && candidate.slug === child.entitySchemaSlug,
			);
			if (
				!target ||
				parent !== target.slug ||
				child.identityProperties.some((property) => !target.propertiesSchema.fields[property])
			) {
				throw new Error(
					`Entity schema ${entitySchema.slug} user-state child must declare a matching target and identity properties`,
				);
			}
		}
		for (const evidence of entitySchema.userState?.evidence ?? []) {
			if (evidence.eventSchema.owner.kind !== "self") {
				continue;
			}
			const target = source.entitySchemas.find(
				(candidate) =>
					candidate.pluginId === entitySchema.pluginId &&
					candidate.slug === evidence.eventSchema.entitySchemaSlug,
			);
			const event = target?.eventSchemas.find(
				(candidate) => candidate.slug === evidence.eventSchema.slug,
			);
			const property = event?.propertiesSchema.fields[evidence.subjectProperty];
			if (property?.type !== "string" || property.reference?.kind !== "entity-id") {
				throw new Error(
					`Entity schema ${entitySchema.slug} user-state evidence must select a declared entity reference`,
				);
			}
		}
		assertUniqueEventSlugs(entitySchema.slug, entitySchema.eventSchemas);
		const groupIssue = pluginEventGroupIssue(entitySchema.eventSchemas);
		if (groupIssue !== undefined) {
			throw new Error(groupIssue);
		}
		for (const eventSchema of entitySchema.eventSchemas) {
			if (eventSchema.pluginId !== entitySchema.pluginId) {
				throw new Error(`Event schema ${eventSchema.slug} owner does not match its entity schema`);
			}
			assertSchemaDefinition(
				"event",
				`${entitySchema.slug}:${eventSchema.slug}`,
				eventSchema.propertiesSchema,
				{ allowEventReferences: true },
			);
			if (eventSchema.projection) {
				assertSchemaDefinition(
					"event projection",
					`${entitySchema.slug}:${eventSchema.slug}`,
					eventSchema.projection.propertiesSchema,
				);
			}
		}
	}

	for (const relationshipSchema of source.relationshipSchemas) {
		if (!validates(relationshipSchema.pluginId)) {
			continue;
		}
		assertSchemaDefinition(
			"relationship",
			relationshipSchema.slug,
			relationshipSchema.propertiesSchema,
		);
		if (relationshipSchema.projection) {
			assertSchemaDefinition(
				"relationship projection",
				relationshipSchema.slug,
				relationshipSchema.projection.propertiesSchema,
			);
		}
		for (const entitySchemaSlug of [
			relationshipSchema.sourceEntitySchemaSlug,
			relationshipSchema.targetEntitySchemaSlug,
		]) {
			if (
				entitySchemaSlug !== null &&
				!Object.hasOwn(
					entitySchemas,
					definitionKey("entity", definitionOwner(relationshipSchema.pluginId), entitySchemaSlug),
				)
			) {
				throw new Error(
					`Relationship schema ${relationshipSchema.slug} references missing entity schema ${entitySchemaSlug}`,
				);
			}
		}
	}

	for (const signalSchema of source.signalSchemas) {
		if (!validates(signalSchema.pluginId)) {
			continue;
		}
		assertSchemaDefinition("signal", signalSchema.slug, signalSchema.propertiesSchema);
		if (
			signalSchema.audiencePolicy.kind === "related_users" &&
			!Object.hasOwn(
				relationshipSchemas,
				definitionKey(
					"relationship",
					definitionOwner(signalSchema.pluginId),
					signalSchema.audiencePolicy.relationshipSchemaSlug,
				),
			)
		) {
			throw new Error(
				`Signal schema ${signalSchema.slug} references missing relationship schema ${signalSchema.audiencePolicy.relationshipSchemaSlug}`,
			);
		}
	}
};

export const buildDefinitionSnapshot = (
	source: DefinitionSource,
	validates: (pluginId: null | string) => boolean = () => true,
	savedViewIssue: (view: SavedViewDefinition) => undefined | SavedViewIssue = (view) =>
		validates(view.pluginId)
			? savedViewDefinitionIssue({ ...view, options: { kernelBuiltin: view.pluginId === null } })
			: undefined,
): DefinitionSnapshot => {
	const cloned = structuredClone(source);
	const savedViews = definitionRecord("saved-view", cloned.savedViews);
	const calendarSources = definitionRecord("calendar-source", cloned.calendarSources);
	const signalSchemas = definitionRecord("signal", cloned.signalSchemas);
	const entitySchemas = definitionRecord("entity", cloned.entitySchemas);
	const relationshipSchemas = definitionRecord("relationship", cloned.relationshipSchemas);
	validateDefinitionSource(cloned, entitySchemas, relationshipSchemas, validates, savedViewIssue);
	return deepFreeze({
		savedViews,
		signalSchemas,
		calendarSources,
		relationshipSchemas,
		entitySchemas: Object.fromEntries(
			Object.entries(entitySchemas).map(([key, { eventSchemas, ...entitySchema }]) => [
				key,
				{
					...entitySchema,
					mergeIdentityProperties: entitySchema.mergeIdentityProperties ?? [],
					eventSchemas: Object.fromEntries(
						eventSchemas.map((definition) => [definition.slug, definition]),
					),
				},
			]),
		),
	});
};

export const definitionSourceFromSnapshot = (snapshot: DefinitionSnapshot): DefinitionSource => ({
	savedViews: Object.values(snapshot.savedViews),
	signalSchemas: Object.values(snapshot.signalSchemas),
	calendarSources: Object.values(snapshot.calendarSources),
	relationshipSchemas: Object.values(snapshot.relationshipSchemas),
	entitySchemas: Object.values(snapshot.entitySchemas).map(({ eventSchemas, ...entitySchema }) =>
		Object.assign({}, entitySchema, { eventSchemas: Object.values(eventSchemas) }),
	),
});

const validateProperties = (
	kind: string,
	slug: string,
	properties: unknown,
	propertiesSchema: undefined | PropertySchema,
	owner: DefinitionOwner,
): Effect.Effect<Record<string, unknown>, DefinitionNotFound | PropertyValidationError> =>
	propertiesSchema
		? parsePropertyValues({ kind, properties, propertiesSchema })
		: Effect.fail(new DefinitionNotFound({ kind, slug, owner }));

export const definitionLookup = (snapshot: DefinitionSnapshot) => {
	const getEntitySchema = ({ slug, owner }: DeclarationReference) =>
		snapshot.entitySchemas[definitionKey("entity", owner, slug)];
	const getSignalSchema = ({ slug, owner }: DeclarationReference) =>
		snapshot.signalSchemas[definitionKey("signal", owner, slug)];
	const getSavedView = ({ slug, owner }: DeclarationReference) =>
		snapshot.savedViews[definitionKey("saved-view", owner, slug)];
	const getRelationshipSchema = ({ slug, owner }: DeclarationReference) =>
		snapshot.relationshipSchemas[definitionKey("relationship", owner, slug)];
	const getEventSchema = ({ slug, owner, entitySchemaSlug }: EventSchemaReference) =>
		getEntitySchema({ owner, slug: entitySchemaSlug })?.eventSchemas[slug];
	const validateEntityProperties = (reference: DeclarationReference, properties: unknown) =>
		validateProperties(
			"Entity",
			reference.slug,
			properties,
			getEntitySchema(reference)?.propertiesSchema,
			reference.owner,
		);
	const validateEventProperties = (reference: EventSchemaReference, properties: unknown) =>
		validateProperties(
			"Event",
			`${reference.entitySchemaSlug}:${reference.slug}`,
			properties,
			getEventSchema(reference)?.propertiesSchema,
			reference.owner,
		);
	const validateSignalProperties = (reference: DeclarationReference, properties: unknown) =>
		validateProperties(
			"Signal",
			reference.slug,
			properties,
			getSignalSchema(reference)?.propertiesSchema,
			reference.owner,
		);
	const validateRelationshipProperties = (reference: DeclarationReference, properties: unknown) =>
		validateProperties(
			"Relationship",
			reference.slug,
			properties,
			getRelationshipSchema(reference)?.propertiesSchema,
			reference.owner,
		);

	return {
		getSavedView,
		getEventSchema,
		getEntitySchema,
		getSignalSchema,
		getRelationshipSchema,
		validateEventProperties,
		validateEntityProperties,
		validateSignalProperties,
		validateRelationshipProperties,
	};
};
