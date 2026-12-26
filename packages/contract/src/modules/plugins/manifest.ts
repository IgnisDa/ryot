import { Message } from "@ryot-io/i18n/message";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { canonicalRelativePosixPathIssue } from "@ryot-io/ts-utils/path";
import { isObjectRecord, isUnknownArray } from "@ryot-io/ts-utils/predicates";
import { DateTime, Option, Result, Schema, SchemaGetter } from "effect";

import { PluginPackageId, SignalSchemaSlug } from "../../schema/brands";
import { Entitlement } from "../../schema/entitlement";
import { JsonValue } from "../../schema/json";
import {
	type AppPropertyDefinition,
	type PropertySchema,
	propertySchemaTexts,
} from "../../schema/property-schema";
import { HttpUrl, strictStruct } from "../../schema/utils";
import { isSupportedUploadFileExtension } from "../assets/upload-policy";
import {
	AutomationAfterInputProjection,
	AutomationPolicyInputProjection,
	AutomationRetryPolicy,
	AutomationSource,
} from "../automations/lifecycle";
import { browserSourceFields } from "../browser-sources/schemas";
import { AuthoredProviderLibraryMembership } from "../entity-providers/schemas";
import { FOLD_LIMITS } from "../events/folds";
import { authoredBrowseFieldTexts, AuthoredEntitySchemaBrowse } from "../filters/browse";
import { Filter } from "../filters/schemas";
import { ListLayout, PublishedMark, PublishedUnit } from "../publishing/schemas";
import { relationshipEnds } from "../relationships/orientation";
import {
	FieldSelection,
	Include,
	mapScalarExpression,
	pluginIdentityReferences,
	PluginRyotQLDocument,
} from "../ryotql/authored";
import { OutputFieldKey } from "../ryotql/language";
import { PluginParameterSchema } from "../ryotql/parameters";
import {
	AuthoredCountText,
	AuthoredRowText,
	rowSourceAliases,
	rowSourceDocument,
	RowSourcePrecision,
	rowSourceProjectedKeys,
	RowSourceQuery,
} from "../ryotql/row-source";
import {
	AuthoredEntityBrowserSavedViewSettings,
	AuthoredSavedViewSubject,
	authoredSavedViewTexts,
	withAuthoredSavedViewConfig,
} from "../saved-views/schemas";
import { POLICY_SAFE_SANDBOX_CAPABILITIES } from "../scripts/wire";
import { parseVersion } from "../system/version";
import { PluginEventGroup } from "./event-groups";
import {
	hasReachableExternalEffects,
	hasValidExecutableDependencies,
	SourcePlan,
} from "./execution";
import { SandboxExecutionMetadata } from "./execution-metadata";
import {
	httpOriginAllows,
	httpOriginPattern,
	httpRequestOrigin,
	isServerUrlProperty,
	serverUrlFieldKeys,
} from "./http-origins";
import { AuthoredPropertySchema, type AuthoredSchemaText, ManifestText } from "./manifest-text";
import { pluginConfigEnvironmentKey } from "./plugin-config";
import { presentationDeclarationIssue, PublishingProjection } from "./presentation";
import {
	PluginProviderOperation,
	ProviderEntityInputs,
	ProviderRelatedInputs,
} from "./provider-inputs";
import {
	AuthoredEventSchemaReference,
	AuthoredRelationshipSchemaReference,
	DeclaredDefinitionOwner,
	identityTupleKey,
	type PluginIdentityReference,
	pluginPackageKey,
	PluginPackageReference,
	SelfDefinitionOwner,
} from "./references";

export const comparePluginRoutePaths = (left: string, right: string) => {
	const leftSegments = left.split("/");
	const rightSegments = right.split("/");
	for (let index = 0; index < Math.max(leftSegments.length, rightSegments.length); index += 1) {
		const leftSegment = leftSegments[index] ?? "";
		const rightSegment = rightSegments[index] ?? "";
		const dynamicOrder = Number(leftSegment.startsWith("$")) - Number(rightSegment.startsWith("$"));
		if (dynamicOrder !== 0) {
			return dynamicOrder;
		}
		const segmentOrder = compareCodeUnits(leftSegment, rightSegment);
		if (segmentOrder !== 0) {
			return segmentOrder;
		}
	}
	return compareCodeUnits(left, right);
};

export const pluginManifestSlug = Schema.String.pipe(
	Schema.check(
		Schema.makeFilter((value) =>
			/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(value) ? true : "Expected a plugin manifest slug",
		),
	),
);

const PluginClientSourceEntry = Schema.String.pipe(
	Schema.check(
		Schema.makeFilter((entry) =>
			canonicalRelativePosixPathIssue(entry) === null &&
			entry.startsWith("client/") &&
			(entry.endsWith(".ts") || entry.endsWith(".tsx"))
				? true
				: "Expected a canonical client/**/*.ts or client/**/*.tsx entry",
		),
	),
);

const findPropertyDefinition = <T>(
	select: (property: AppPropertyDefinition<unknown>) => T | undefined,
) => {
	const find = (property: AppPropertyDefinition<unknown>): T | undefined => {
		if (property.type === "array") {
			return find(property.items);
		}
		if (property.type === "object") {
			for (const child of Object.values(property.properties)) {
				const result = find(child);
				if (result !== undefined) {
					return result;
				}
			}
			return undefined;
		}
		return select(property);
	};
	return find;
};

const hasDynamicChoices = findPropertyDefinition((property) =>
	(property.type === "enum" || property.type === "enum-array") &&
	property.choices.kind === "dynamic"
		? true
		: undefined,
);

const hasUploadFormat = findPropertyDefinition((property) =>
	property.type === "string" && property.format?.kind === "upload" ? true : undefined,
);

const unsupportedUploadFileExtension = findPropertyDefinition((property) =>
	property.type === "string" && property.format?.kind === "upload"
		? property.format.allowedFileExtensions.find(
				(extension) => !isSupportedUploadFileExtension(extension),
			)
		: undefined,
);

const hasOAuthConnectionFormat = findPropertyDefinition((property) =>
	property.type === "string" && property.format?.kind === "oauth-connection" ? true : undefined,
);

const rejectsOAuthConnectionFormats = Schema.makeFilter(
	(schema: PropertySchema<unknown>) =>
		Object.values(schema.fields).every((property) => !hasOAuthConnectionFormat(property)) ||
		"OAuth connection fields are only supported by integration provider settings schemas",
);

const PropertySchemaWithoutUploads = Schema.toType(AuthoredPropertySchema).pipe(
	Schema.check(
		Schema.makeFilter(
			(schema) =>
				Object.values(schema.fields).every((property) => !hasUploadFormat(property)) ||
				"Upload fields are only supported by import input schemas",
		),
	),
);

const hasServerUrlFormat = (property: AppPropertyDefinition<unknown>): boolean =>
	isServerUrlProperty(property) ||
	(property.type === "array" && hasServerUrlFormat(property.items)) ||
	(property.type === "object" && Object.values(property.properties).some(hasServerUrlFormat));

const rejectsServerUrlFormats = Schema.makeFilter(
	(schema: PropertySchema<unknown>) =>
		Object.values(schema.fields).every((property) => !hasServerUrlFormat(property)) ||
		"Server URL fields are only supported by plugin config, integration provider settings, and import input schemas",
);

const serverUrlFieldsAreTopLevel = Schema.makeFilter(
	(schema: PropertySchema<unknown>) =>
		Object.values(schema.fields).every(
			(property) => isServerUrlProperty(property) || !hasServerUrlFormat(property),
		) || "Server URL fields must be top-level string fields",
);

const PropertySchemaWithoutConnections = PropertySchemaWithoutUploads.pipe(
	Schema.check(rejectsOAuthConnectionFormats),
);

const PluginPropertySchema = PropertySchemaWithoutConnections.pipe(
	Schema.check(rejectsServerUrlFormats),
);

const hasSecretField = (property: AppPropertyDefinition<unknown>): boolean =>
	property.secret === true ||
	(property.type === "array" && hasSecretField(property.items)) ||
	(property.type === "object" && Object.values(property.properties).some(hasSecretField));

const isUserSettingsProperty = (property: AppPropertyDefinition<unknown>): boolean => {
	if (property.type === "object") {
		return false;
	}
	if (property.type === "array") {
		return ["number", "string", "boolean", "integer"].includes(property.items.type);
	}
	if (property.type === "enum" || property.type === "enum-array") {
		return property.choices.kind === "static";
	}
	return true;
};

export const PluginUserSettingsSchema = PluginPropertySchema.pipe(
	Schema.check(
		Schema.makeFilter(
			(schema) =>
				Object.values(schema.fields).every((property) => !hasSecretField(property)) ||
				"Plugin user settings cannot contain secret fields",
		),
		Schema.makeFilter(
			(schema) =>
				Object.values(schema.fields).every(isUserSettingsProperty) ||
				"Plugin user settings require primitive fields, primitive arrays, or static choices",
		),
	),
);

const IntegrationSettingsSchema = PropertySchemaWithoutUploads.pipe(
	Schema.check(
		Schema.makeFilter(
			(schema) =>
				Object.values(schema.fields).every(
					(property) => property.type === "string" || !hasOAuthConnectionFormat(property),
				) || "OAuth connection fields must be top-level string settings",
		),
		serverUrlFieldsAreTopLevel,
	),
);

const PluginClientExportFields = {
	entry: PluginClientSourceEntry,
	automaticEntityPresentations: Schema.Boolean,
};

const PluginClientPageFields = {
	...PluginClientExportFields,
	kind: Schema.Literal("page"),
	settingsSchema: PluginPropertySchema,
};

const PluginClientComponent = strictStruct({
	...PluginClientExportFields,
	kind: Schema.Literal("component"),
});

const PluginClientPresentation = strictStruct({
	...PluginClientExportFields,
	kind: Schema.Literal("presentation"),
});

const PluginClientExport = Schema.Union([
	PluginClientComponent,
	strictStruct({ ...PluginClientExportFields, kind: Schema.Literal("analytics-section") }),
	strictStruct({ ...PluginClientExportFields, kind: Schema.Literal("home-section") }),
	PluginClientPresentation,
	strictStruct(PluginClientPageFields),
]);

type PluginClientExport = Schema.Schema.Type<typeof PluginClientExport>;

const isPluginManifestSlug = Schema.is(pluginManifestSlug);

const pluginManifestSlugKeys = Schema.makeFilter((record: Readonly<Record<string, unknown>>) =>
	Object.keys(record).every(isPluginManifestSlug) ? true : "Expected plugin manifest slug keys",
);

const PluginClientExports = Schema.Record(Schema.String, PluginClientExport).pipe(
	Schema.check(pluginManifestSlugKeys),
);

/**
 * How many plugins a manifest may depend on, and how many bytes of client and shared TypeScript
 * sources and generated message modules a build may type-check against, per dependency and in total.
 */
export const PLUGIN_DEPENDENCY_LIMITS = {
	count: 8,
	sourceBytes: 2 * 1024 * 1024,
	totalSourceBytes: 4 * 1024 * 1024,
} as const;

export const PluginDependencies = Schema.Record(Schema.String, PluginPackageReference).pipe(
	Schema.check(
		pluginManifestSlugKeys,
		Schema.makeFilter(
			(record: Readonly<Record<string, unknown>>) =>
				Object.keys(record).length <= PLUGIN_DEPENDENCY_LIMITS.count ||
				`Expected at most ${PLUGIN_DEPENDENCY_LIMITS.count} dependencies`,
		),
	),
);

const PluginEntityPresentation = strictStruct({
	owner: Schema.Array(FieldSelection),
	entity: Schema.Array(FieldSelection),
	settings: Schema.optional(Schema.Boolean),
	publishing: Schema.optional(PublishingProjection),
	ownerIncludes: Schema.optional(Schema.NonEmptyArray(Include)),
});
type PluginEntityPresentation = typeof PluginEntityPresentation.Type;

export const PluginClientEntities = Schema.Record(
	pluginManifestSlug,
	strictStruct({
		createRoute: Schema.optional(Schema.String),
		detailPage: Schema.optional(pluginManifestSlug),
		gridPresentation: Schema.optional(pluginManifestSlug),
		listPresentation: Schema.optional(pluginManifestSlug),
		presentation: Schema.optional(PluginEntityPresentation),
	}),
);

const COLLECTION_PAGE_ROUTE_PARAM = "$collectionId";

export const PluginClientCollectionPages = Schema.Record(
	pluginManifestSlug,
	strictStruct({
		label: ManifestText,
		route: Schema.String,
		icon: Schema.NonEmptyString,
		entitySchemaSlugs: Schema.NonEmptyArray(pluginManifestSlug),
	}),
);

export const collectionPagePath = (route: string, collectionId: string) =>
	route
		.split("/")
		.map((segment) =>
			segment === COLLECTION_PAGE_ROUTE_PARAM ? encodeURIComponent(collectionId) : segment,
		)
		.join("/");

const PLUGIN_ASSISTANT_STARTERS_MAX = 3;
export const PluginAssistantStarters = Schema.Array(ManifestText).check(
	Schema.isMaxLength(PLUGIN_ASSISTANT_STARTERS_MAX),
);

/**
 * What finishes a step. The newest event, relationship or owned entity with this schema is also the
 * item another step can open: the entity of an event, or the source of a relationship.
 */
const PluginGettingStartedCompletion = strictStruct({
	schemaSlug: pluginManifestSlug,
	kind: Schema.Literals(["entity", "event", "relationship"]),
});
export type PluginGettingStartedCompletion = typeof PluginGettingStartedCompletion.Type;

export const PluginGettingStartedSteps = Schema.Record(
	pluginManifestSlug,
	strictStruct({
		title: ManifestText,
		action: ManifestText,
		sortOrder: Schema.Finite,
		completedBy: PluginGettingStartedCompletion,
		opens: Schema.Union([
			strictStruct({ kind: Schema.Literal("trackers") }),
			strictStruct({
				step: pluginManifestSlug,
				kind: Schema.Literal("item"),
				search: Schema.optional(Schema.Record(Schema.NonEmptyString, Schema.String)),
			}),
			strictStruct({ path: Schema.NonEmptyString, kind: Schema.Literal("route") }),
		]),
	}),
);
export type PluginGettingStartedSteps = typeof PluginGettingStartedSteps.Type;

export const ClientSectionSlot = Schema.Literals(["analytics", "home"]);
export type ClientSectionSlot = typeof ClientSectionSlot.Type;

export const CLIENT_SECTION_SLOTS = {
	home: { field: "homeSections", exportKind: "home-section" },
	analytics: { field: "analyticsSections", exportKind: "analytics-section" },
} as const satisfies Record<
	ClientSectionSlot,
	{ readonly field: string; readonly exportKind: PluginClientExport["kind"] }
>;

const PluginClientSectionFields = {
	name: ManifestText,
	sortOrder: Schema.Finite,
	icon: Schema.NonEmptyString,
};

const PluginClientSections = Schema.Record(
	pluginManifestSlug,
	strictStruct({ ...PluginClientSectionFields, exportName: pluginManifestSlug }),
);

export const PluginClientCapability = Schema.Literals([
	"haptics",
	"scheduled-alerts",
	"keep-awake",
	"live-activities",
	"file-sharing",
]);
export type PluginClientCapability = typeof PluginClientCapability.Type;

const PluginClientFields = {
	homeView: Schema.NullOr(pluginManifestSlug),
	entities: Schema.optional(PluginClientEntities),
	notFoundPage: Schema.optional(pluginManifestSlug),
	gettingStarted: Schema.optional(PluginGettingStartedSteps),
	assistantStarters: Schema.optional(PluginAssistantStarters),
	collectionPages: Schema.optional(PluginClientCollectionPages),
	capabilities: Schema.optional(Schema.Array(PluginClientCapability).check(Schema.isUnique())),
	trackers: Schema.optional(
		Schema.Record(
			pluginManifestSlug,
			strictStruct({
				name: Schema.optional(ManifestText),
				search: Schema.Array(pluginManifestSlug),
				suggested: Schema.optional(Schema.Boolean),
				action: Schema.optional(pluginManifestSlug),
				providerSearch: Schema.optional(Schema.Boolean),
				capturePath: Schema.optional(Schema.NonEmptyString),
			}),
		),
	),
};

export const PluginClientEntry = strictStruct({
	...PluginClientFields,
	exports: Schema.optional(PluginClientExports),
	homeSections: Schema.optional(PluginClientSections),
	analyticsSections: Schema.optional(PluginClientSections),
	routes: Schema.optional(Schema.Record(Schema.String, pluginManifestSlug)),
});

export type PluginClientEntry = Schema.Schema.Type<typeof PluginClientEntry>;

const PluginClientSectionSource = {
	...PluginClientExportFields,
	sections: Schema.optional(
		Schema.Record(pluginManifestSlug, strictStruct(PluginClientSectionFields)),
	),
};

const PluginClientExportSource = Schema.Union([
	PluginClientComponent,
	PluginClientPresentation,
	strictStruct({ ...PluginClientSectionSource, kind: Schema.Literal("home-section") }),
	strictStruct({ ...PluginClientSectionSource, kind: Schema.Literal("analytics-section") }),
	strictStruct({ ...PluginClientPageFields, routes: Schema.optional(Schema.Array(Schema.String)) }),
]);

export const PluginClientSource = strictStruct({
	...PluginClientFields,
	exports: Schema.Record(Schema.String, PluginClientExportSource).pipe(
		Schema.check(pluginManifestSlugKeys),
	),
});

export const PluginMetadata = strictStruct({
	name: ManifestText,
	icon: Schema.String,
	version: Schema.String,
	description: ManifestText,
	packageId: PluginPackageId,
});

export type PluginMetadata = Schema.Schema.Type<typeof PluginMetadata>;

export const PluginProjection = strictStruct({ propertiesSchema: PluginPropertySchema });

export type PluginProjection = Schema.Schema.Type<typeof PluginProjection>;

/** Projection fields the kernel stores as typed columns, so lists filter and order links by them. */
export const PluginProjectionKeys = strictStruct({
	sort: Schema.NonEmptyString,
	filter: Schema.NonEmptyString,
});

export type PluginProjectionKeys = Schema.Schema.Type<typeof PluginProjectionKeys>;

/** The key columns stored with validated projection properties; an absent or invalid key is null. */
export const projectionKeyValues = (
	keys: undefined | PluginProjectionKeys,
	properties: Readonly<Record<string, unknown>>,
) => {
	const text = (field: string | undefined) => {
		const value = field === undefined ? undefined : properties[field];
		return typeof value === "string" ? value : null;
	};
	return {
		filterKey: text(keys?.filter),
		sortAt: Option.getOrNull(
			Option.map(
				Schema.decodeUnknownOption(Schema.DateTimeUtcFromString)(text(keys?.sort)),
				DateTime.formatIso,
			),
		),
	};
};

const PluginRelationshipProjection = strictStruct({
	propertiesSchema: PluginPropertySchema,
	keys: Schema.optional(PluginProjectionKeys),
});

/** What an amount becomes in a sentence: a share out of 100, or one part of a length of time. */
const HistoryAmount = Schema.Literals([
	"percent",
	"hours-of-minutes",
	"minutes-of-minutes",
	"hours-of-seconds",
	"minutes-of-seconds",
]);
export type HistoryAmount = typeof HistoryAmount.Type;

/**
 * A property of the record, or of the item it is on, by its dotted path; or fixed text; or the name
 * of what the item is part of, reached by following these relationships to their source in turn.
 */
const HistoryParam = Schema.Union([
	strictStruct({ text: Schema.NonEmptyString }),
	strictStruct({ partOf: Schema.NonEmptyArray(Schema.NonEmptyString) }),
	strictStruct({ event: Schema.NonEmptyString, amount: Schema.optionalKey(HistoryAmount) }),
	strictStruct({ entity: Schema.NonEmptyString, amount: Schema.optionalKey(HistoryAmount) }),
]);
export type HistoryParam = typeof HistoryParam.Type;

/** What a record says happened, such as "Read to page 120". */
const HistorySentence = strictStruct({
	text: ManifestText,
	params: Schema.Record(Schema.String, HistoryParam),
});
export type HistorySentence = typeof HistorySentence.Type;

export const EventHistory = strictStruct({
	/** Plural name for a count of these entities, for schemas no navigation destination names. */
	totalName: Schema.optionalKey(ManifestText),
	component: Schema.optionalKey(Schema.Boolean),
	/** Says how many items a day's records are on, in place of a line for each. */
	together: Schema.optionalKey(AuthoredCountText),
	importedBy: Schema.optionalKey(Schema.NonEmptyString),
	unknownDate: Schema.optionalKey(Schema.NonEmptyString),
	sessionStart: Schema.optionalKey(Schema.NonEmptyString),
	calculatedBy: Schema.optionalKey(Schema.NonEmptyString),
	calendarDate: Schema.optionalKey(Schema.NonEmptyString),
	/** Counts the records of one session as one, where a day or week counts each item once. */
	countedBy: Schema.optionalKey(Schema.Literal("session")),
	/** The first sentence whose properties the record has replaces the event's name. */
	sentences: Schema.optionalKey(Schema.Array(HistorySentence)),
	role: Schema.optionalKey(Schema.Literals(["completion", "session"])),
});
export type EventHistory = typeof EventHistory.Type;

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
		/** Title of the form for a new entity, such as "New book". */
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

const reservedRollupNames = ["at", "day", "rollup", "rowKey", "pluginId", "subjectEntityId"];

const PluginFoldRollupName = Schema.String.pipe(
	Schema.check(
		Schema.makeFilter(
			(value) =>
				(/^[a-z][A-Za-z0-9]*$/.test(value) && !reservedRollupNames.includes(value)) ||
				`Expected a camelCase rollup field name other than ${reservedRollupNames.join(", ")}`,
		),
	),
);

/**
 * Rows a fold stores per subject and row key for aggregation. The order of `dimensions` and `measures`
 * fixes the stored slot of each name, so reordering them changes what stored rows mean.
 */
export const PluginFoldRollup = strictStruct({
	slug: pluginManifestSlug,
	dimensions: Schema.Array(
		strictStruct({ name: PluginFoldRollupName, type: Schema.Literals(["string", "entity"]) }),
	).check(Schema.isMaxLength(FOLD_LIMITS.rollupDimensions)),
	measures: Schema.Array(
		strictStruct({ name: PluginFoldRollupName, type: Schema.Literals(["number", "count"]) }),
	).check(Schema.isMinLength(1), Schema.isMaxLength(FOLD_LIMITS.rollupMeasures)),
}).pipe(
	Schema.check(
		Schema.makeFilter(
			({ measures, dimensions }) =>
				new Set([...dimensions, ...measures].map(({ name }) => name)).size ===
					dimensions.length + measures.length || "Expected distinct dimension and measure names",
		),
	),
);

export type PluginFoldRollup = Schema.Schema.Type<typeof PluginFoldRollup>;

const PluginFoldSubject = strictStruct({
	owner: DeclaredDefinitionOwner,
	entitySchemaSlug: pluginManifestSlug,
});

/**
 * A fold of one subject entity schema. `events` routes the owner-qualified event schemas' changes to
 * its subjects. `entityProperties` names the entity properties the fold reads: of its subjects, and of
 * the entities and sessions its events are on. A change to one replays the subjects that read it; any
 * other content change leaves their values as they are.
 */
export const PluginFold = strictStruct({
	subject: PluginFoldSubject,
	scriptSlug: Schema.NonEmptyString,
	events: Schema.NonEmptyArray(
		strictStruct({ owner: DeclaredDefinitionOwner, eventSchemaSlug: pluginManifestSlug }),
	),
	entityProperties: Schema.Array(
		strictStruct({
			owner: DeclaredDefinitionOwner,
			entitySchemaSlug: pluginManifestSlug,
			properties: Schema.NonEmptyArray(Schema.NonEmptyString),
		}),
	),
	rollups: Schema.optional(
		Schema.Array(PluginFoldRollup).check(
			Schema.isMaxLength(FOLD_LIMITS.rollups),
			Schema.makeFilter(
				(rollups) =>
					new Set(rollups.map(({ slug }) => slug)).size === rollups.length ||
					"Expected distinct rollup slugs",
			),
		),
	),
});

export type PluginFold = Schema.Schema.Type<typeof PluginFold>;

/** What a fold definition declares; the build writes one `folds` entry per subject. */
export const PluginFoldDeclaration = strictStruct({
	events: PluginFold.fields.events,
	rollups: PluginFold.fields.rollups,
	subjects: Schema.NonEmptyArray(
		strictStruct({
			...PluginFoldSubject.fields,
			entityProperties: PluginFold.fields.entityProperties,
		}),
	),
});

export type PluginFoldDeclaration = Schema.Schema.Type<typeof PluginFoldDeclaration>;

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

export const PluginSignalAudiencePolicy = Schema.Union([
	strictStruct({ kind: Schema.Literal("actor") }),
	strictStruct({
		kind: Schema.Literal("related_users"),
		relationshipSchemaSlug: Schema.String,
		subjectSide: Schema.Literals(["source", "target"]),
	}),
]);

export type PluginSignalAudiencePolicy = Schema.Schema.Type<typeof PluginSignalAudiencePolicy>;

export const PluginSignalSchema = strictStruct({
	name: ManifestText,
	slug: pluginManifestSlug,
	propertiesSchema: PluginPropertySchema,
	notificationHookSlug: pluginManifestSlug,
	audiencePolicy: PluginSignalAudiencePolicy,
	catalogState: Schema.Literals(["active", "hidden"]),
});

export type PluginSignalSchema = Schema.Schema.Type<typeof PluginSignalSchema>;

export const PluginSavedView = withAuthoredSavedViewConfig({
	name: ManifestText,
	icon: Schema.String,
	slug: pluginManifestSlug,
	sortOrder: Schema.Finite,
});

export type PluginSavedView = Schema.Schema.Type<typeof PluginSavedView>;

export const PluginCalendarSource = strictStruct({
	name: ManifestText,
	icon: Schema.String,
	startAt: OutputFieldKey,
	slug: pluginManifestSlug,
	precision: RowSourcePrecision,
	subject: AuthoredSavedViewSubject,
	art: Schema.optional(OutputFieldKey),
	query: Schema.toType(RowSourceQuery),
	done: Schema.optional(OutputFieldKey),
	/** The entity an occurrence opens, where that is not its subject. */
	opens: Schema.optional(OutputFieldKey),
	caption: Schema.optional(AuthoredRowText),
	instantAt: Schema.optional(OutputFieldKey),
	/** Says how many occurrences one subject has in a day, in place of a line for each. */
	together: Schema.optional(AuthoredCountText),
});

export type PluginCalendarSource = Schema.Schema.Type<typeof PluginCalendarSource>;

const positiveInt = Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0)));

export const PluginSignalSchedule = strictStruct({
	dueAt: OutputFieldKey,
	slug: pluginManifestSlug,
	signal: SignalSchemaSlug,
	occurrence: OutputFieldKey,
	precision: RowSourcePrecision,
	subject: AuthoredSavedViewSubject,
	query: Schema.toType(RowSourceQuery),
	delayDays: Schema.optional(positiveInt),
	entitlement: Schema.optional(Entitlement),
	instantAt: Schema.optional(OutputFieldKey),
	properties: Schema.Record(Schema.String, OutputFieldKey),
	freshness: Schema.optional(
		strictStruct({ maxAgeHours: positiveInt, confirmedAt: OutputFieldKey }),
	),
});

export type PluginSignalSchedule = Schema.Schema.Type<typeof PluginSignalSchedule>;

const sandboxManifestString = Schema.String.pipe(
	Schema.check(
		Schema.makeFilter((value) =>
			value.length > 0 && value === value.trim()
				? true
				: "Expected a non-empty string without surrounding whitespace",
		),
	),
);

const sandboxManifestSlug = pluginManifestSlug;

const normalizeHttpOrigin = (value: string) => {
	const parsed = Result.try(() => new URL(value));
	if (Result.isFailure(parsed)) {
		return null;
	}
	const url = parsed.success;
	return url.href === `${url.origin}/` && !url.hostname.includes("*")
		? httpRequestOrigin(value)
		: null;
};

const httpOrigin = Schema.String.pipe(
	Schema.check(
		Schema.makeFilter((value) =>
			normalizeHttpOrigin(value) === null ? "Expected an HTTP(S) URL origin" : true,
		),
	),
	Schema.decode({
		decode: SchemaGetter.transform((value) => normalizeHttpOrigin(value) ?? value),
		encode: SchemaGetter.transform((value) => normalizeHttpOrigin(value) ?? value),
	}),
);
const safePositiveInteger = Schema.Finite.pipe(
	Schema.check(
		Schema.makeFilter((value) =>
			Number.isSafeInteger(value) && value > 0 ? true : "Expected a safe positive integer",
		),
	),
);
const safeBatchMaxItems = safePositiveInteger.pipe(Schema.check(Schema.isLessThanOrEqualTo(1_000)));

export const PluginHttpRateLimit = strictStruct({
	key: sandboxManifestSlug,
	requests: safePositiveInteger,
	intervalMs: safePositiveInteger,
	origins: Schema.Array(httpOrigin).pipe(
		Schema.check(
			Schema.makeFilter((origins) =>
				origins.length > 0 ? true : "Expected at least one HTTP(S) URL origin",
			),
		),
	),
});

export type PluginHttpRateLimit = Schema.Schema.Type<typeof PluginHttpRateLimit>;

const PluginHttpRateLimits = Schema.Array(PluginHttpRateLimit).pipe(
	Schema.check(
		Schema.makeFilter((declarations) => {
			const keys = declarations.map(({ key }) => key);
			const origins = declarations.flatMap((declaration) => declaration.origins);
			return new Set(keys).size === keys.length && new Set(origins).size === origins.length
				? true
				: "Expected unique HTTP rate limit keys and origins";
		}),
	),
);

const normalizeDeclaredHttpOrigin = (value: string) =>
	normalizeHttpOrigin(value) ?? httpOriginPattern(value);

const declaredHttpOrigin = Schema.String.pipe(
	Schema.check(
		Schema.makeFilter((value) =>
			normalizeDeclaredHttpOrigin(value) === null
				? "Expected an HTTP(S) URL origin, https://* for every HTTPS host, or one whose host starts with a single *. label followed by a domain"
				: true,
		),
	),
	Schema.decode({
		decode: SchemaGetter.transform((value) => normalizeDeclaredHttpOrigin(value) ?? value),
		encode: SchemaGetter.transform((value) => normalizeDeclaredHttpOrigin(value) ?? value),
	}),
);

/** The HTTP(S) origins a plugin's scripts call, besides the servers people enter in server URL fields. */
export const PluginHttpOrigins = Schema.Array(declaredHttpOrigin).pipe(
	Schema.check(
		Schema.makeFilter((origins) =>
			new Set(origins).size === origins.length ? true : "Expected unique HTTP(S) URL origins",
		),
	),
);

const pluginConfigFieldTypes = new Set(["enum", "string", "number", "integer", "boolean"]);

export const PluginConfigSchema = PropertySchemaWithoutConnections.pipe(
	Schema.check(
		Schema.makeFilter((schema) =>
			schema.unknownKeys === "strict" &&
			schema.rules === undefined &&
			Object.values(schema.fields).every(
				(field) =>
					pluginConfigFieldTypes.has(field.type) &&
					field.translatable === undefined &&
					((field.type !== "number" && field.type !== "integer") || field.normalize === undefined),
			)
				? true
				: "Expected a strict, top-level plugin config schema without translation, normalization, or rules",
		),
	),
);

export type PluginConfigSchema = Schema.Schema.Type<typeof PluginConfigSchema>;

const PluginScriptFields = {
	...SandboxExecutionMetadata.fields,
	entry: Schema.String,
	slug: sandboxManifestSlug,
	name: sandboxManifestString,
};

export const PluginProviderInformation = strictStruct({
	source: sandboxManifestString,
	canonicalLanguage: Schema.optional(sandboxManifestString),
});

export type PluginProviderInformation = Schema.Schema.Type<typeof PluginProviderInformation>;

export const PluginProvider = strictStruct({
	name: ManifestText,
	slug: sandboxManifestSlug,
	rootEntitySchemaSlug: Schema.String,
	information: PluginProviderInformation,
});

export type PluginProvider = Schema.Schema.Type<typeof PluginProvider>;

const providerOperationsDeclare = (
	script: { readonly providerOperations: ReadonlyArray<PluginProviderOperation> } & Partial<
		Record<"assetInputs" | "relatedInputs" | "translationInputs" | "searchOptionsSchema", unknown>
	>,
) => {
	const declares = (operation: PluginProviderOperation) =>
		script.providerOperations.includes(operation);
	return (
		(new Set(script.providerOperations).size === script.providerOperations.length &&
			declares("details") &&
			declares("assets") === (script.assetInputs !== undefined) &&
			declares("translate") === (script.translationInputs !== undefined) &&
			(declares("related") || script.relatedInputs === undefined) &&
			(declares("search") || script.searchOptionsSchema === undefined)) ||
		"A provider declares details and unique operations; asset and translation inputs exactly with their operation, related inputs and search options only with theirs"
	);
};

export const PluginScript = Schema.Union([
	strictStruct({
		...PluginScriptFields,
		kind: Schema.Literal("operation"),
		providerSlug: Schema.optional(sandboxManifestSlug),
	}),
	strictStruct({ ...PluginScriptFields, kind: Schema.Literal("fold") }),
	strictStruct({ ...PluginScriptFields, kind: Schema.Literal("page-recognition") }),
	strictStruct({
		...PluginScriptFields,
		kind: Schema.Literal("query"),
		capabilities: Schema.Array(Schema.Literals([...POLICY_SAFE_SANDBOX_CAPABILITIES])),
	}),
	strictStruct({
		...PluginScriptFields,
		capabilities: Schema.Tuple([]),
		kind: Schema.Literal("workflow"),
	}),
	strictStruct({
		...PluginScriptFields,
		kind: Schema.Literal("automation"),
		automationType: Schema.Literal("automation"),
		inputProjection: AutomationAfterInputProjection,
	}),
	strictStruct({
		...PluginScriptFields,
		kind: Schema.Literal("automation"),
		automationType: Schema.Literal("policy"),
		inputProjection: AutomationPolicyInputProjection,
		capabilities: Schema.Array(Schema.Literals([...POLICY_SAFE_SANDBOX_CAPABILITIES])),
	}),
	strictStruct({
		...PluginScriptFields,
		kind: Schema.Literal("provider"),
		/** Origins only this provider's runs call, besides the plugin's `httpOrigins`. */
		httpOrigins: Schema.optional(PluginHttpOrigins),
		assetInputs: Schema.optional(ProviderEntityInputs),
		relatedInputs: Schema.optional(ProviderRelatedInputs),
		translationInputs: Schema.optional(ProviderEntityInputs),
		providerOperations: Schema.Array(PluginProviderOperation),
		searchOptionsSchema: Schema.optional(PluginPropertySchema),
	}).pipe(Schema.check(Schema.makeFilter(providerOperationsDeclare))),
]);

export type PluginScript = Schema.Schema.Type<typeof PluginScript>;

const PluginCronFields = {
	slug: sandboxManifestSlug,
	description: sandboxManifestString,
	schedule: Schema.Union([
		strictStruct({ cron: sandboxManifestString }),
		strictStruct({ tier: Schema.Literal("infrequent") }),
	]),
};

export const PluginCron = strictStruct({ ...PluginCronFields, scriptSlug: sandboxManifestSlug });

export type PluginCron = Schema.Schema.Type<typeof PluginCron>;

export const PluginUserBootstrapEntity = strictStruct({
	name: sandboxManifestString,
	entitySchemaSlug: sandboxManifestSlug,
	properties: Schema.Record(Schema.String, JsonValue),
});

export type PluginUserBootstrapEntity = Schema.Schema.Type<typeof PluginUserBootstrapEntity>;

const PluginUserBootstrap = Schema.Union([
	strictStruct({
		slug: sandboxManifestSlug,
		scriptSlug: sandboxManifestSlug,
		description: sandboxManifestString,
	}),
	strictStruct({
		slug: sandboxManifestSlug,
		description: sandboxManifestString,
		entities: Schema.Array(PluginUserBootstrapEntity).pipe(Schema.check(Schema.isMinLength(1))),
	}),
]);

type PluginUserBootstrap = Schema.Schema.Type<typeof PluginUserBootstrap>;

export const PluginMembership = strictStruct({
	slug: sandboxManifestSlug,
	relationshipSchemaSlug: sandboxManifestSlug,
	targetEntitySchemaSlug: sandboxManifestSlug,
	silentEventProperty: Schema.optional(Schema.String),
	recordEventSchemaSlug: Schema.optional(sandboxManifestSlug),
	memberEntitySchemaSlugs: Schema.Array(sandboxManifestSlug).pipe(
		Schema.check(Schema.isMinLength(1)),
	),
	join: strictStruct({
		events: Schema.Boolean,
		providerImport: Schema.Boolean,
		kernelCollectionAdd: Schema.Boolean,
		entityCreate: Schema.Array(sandboxManifestSlug),
	}),
});

export type PluginMembership = Schema.Schema.Type<typeof PluginMembership>;

export const PluginOperationJsonSchema = Schema.Record(Schema.String, JsonValue);

export type PluginOperationJsonSchema = Schema.Schema.Type<typeof PluginOperationJsonSchema>;

export const PluginOperationHints = strictStruct({
	idempotent: Schema.Boolean,
	destructive: Schema.Boolean,
});

export type PluginOperationHints = Schema.Schema.Type<typeof PluginOperationHints>;

/** What an operation definition declares to be callable by clients and the assistant. */
export const PluginOperationPublic = strictStruct({
	hints: PluginOperationHints,
	title: sandboxManifestString,
	description: sandboxManifestString,
	entitlement: Schema.optional(Entitlement),
	demoAccess: Schema.Literals(["allowed", "protected"]),
	numericAction: Schema.optional(
		strictStruct({ title: ManifestText, query: sandboxManifestSlug, rows: Schema.NonEmptyString }),
	),
});

export type PluginOperationPublic = Schema.Schema.Type<typeof PluginOperationPublic>;

export const PluginOperation = strictStruct({
	...PluginOperationPublic.fields,
	slug: sandboxManifestSlug,
	scriptSlug: sandboxManifestSlug,
	input: PluginOperationJsonSchema,
	output: PluginOperationJsonSchema,
});

export type PluginOperation = Schema.Schema.Type<typeof PluginOperation>;

export const PluginWorkflow = strictStruct({
	slug: sandboxManifestSlug,
	scriptSlug: sandboxManifestSlug,
});

export type PluginWorkflow = Schema.Schema.Type<typeof PluginWorkflow>;

const PluginIntegrationProviderFields = {
	name: ManifestText,
	slug: sandboxManifestSlug,
	description: ManifestText,
	settingsSchema: IntegrationSettingsSchema,
};

const PluginBrowserSourceFields = {
	...browserSourceFields,
	/** The page recognition that says what a page shows. */
	recognize: Schema.optional(sandboxManifestSlug),
};

/** What a browser provider receives from the browsers a person connects. */
export const PluginBrowserSource = strictStruct(PluginBrowserSourceFields);

export type PluginBrowserSource = Schema.Schema.Type<typeof PluginBrowserSource>;

export const PluginIntegrationProvider = Schema.Union([
	strictStruct({
		...PluginIntegrationProviderFields,
		scriptSlug: sandboxManifestSlug,
		plan: Schema.optional(SourcePlan),
		lot: Schema.Literals(["yank", "sink"]),
		entitlement: Schema.optional(Entitlement),
	}),
	strictStruct({
		...PluginIntegrationProviderFields,
		...PluginBrowserSourceFields,
		lot: Schema.Literal("browser"),
		scriptSlug: sandboxManifestSlug,
		plan: Schema.optional(SourcePlan),
	}),
	strictStruct({
		...PluginIntegrationProviderFields,
		lot: Schema.Literal("push"),
		entitlement: Schema.optional(Entitlement),
	}),
]);

export type PluginIntegrationProvider = Schema.Schema.Type<typeof PluginIntegrationProvider>;

/** What an instance needs to run a provider. Every browser provider needs Pro. */
export const integrationProviderEntitlement = (provider: {
	readonly entitlement?: undefined | Entitlement;
	readonly lot: PluginIntegrationProvider["lot"];
}): undefined | Entitlement => (provider.lot === "browser" ? "pro" : provider.entitlement);

const reservedOAuthAuthorizeParameters = [
	"scope",
	"state",
	"client_id",
	"redirect_uri",
	"response_type",
	"code_challenge",
	"code_challenge_method",
];

const httpsUrlIssue = (value: string, reservedParameters: ReadonlyArray<string>) => {
	const parsed = Result.try(() => new URL(value));
	if (Result.isFailure(parsed)) {
		return "Expected an HTTPS URL";
	}
	const url = parsed.success;
	if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.hash !== "") {
		return "Expected an HTTPS URL without credentials or fragment";
	}
	return reservedParameters.some((parameter) => url.searchParams.has(parameter))
		? "Expected a URL without reserved OAuth parameters"
		: true;
};

const httpsUrl = (reservedParameters: ReadonlyArray<string> = []) =>
	Schema.String.pipe(
		Schema.check(Schema.makeFilter((value) => httpsUrlIssue(value, reservedParameters))),
	);

const oauthScope = Schema.String.pipe(
	Schema.check(
		Schema.makeFilter((value) =>
			/^[\x21\x23-\x5B\x5D-\x7E]+$/.test(value) ? true : "Expected an OAuth scope",
		),
	),
);

export const PluginOAuthProvider = strictStruct({
	name: ManifestText,
	tokenUrl: httpsUrl(),
	slug: sandboxManifestSlug,
	scopes: Schema.Array(oauthScope),
	issuer: Schema.optional(httpsUrl()),
	pkce: Schema.Literals(["S256", "none"]),
	clientIdConfigKey: sandboxManifestString,
	clientSecretConfigKey: sandboxManifestString,
	authorizeUrl: httpsUrl(reservedOAuthAuthorizeParameters),
	accessTokenLifetimeSeconds: Schema.optional(safePositiveInteger),
	tokenEndpointAuth: Schema.Literals(["client_secret_basic", "client_secret_post"]),
});

export type PluginOAuthProvider = Schema.Schema.Type<typeof PluginOAuthProvider>;

const PluginImportSourceFields = {
	name: ManifestText,
	slug: sandboxManifestSlug,
	description: ManifestText,
	workflowSlug: sandboxManifestSlug,
	plan: Schema.optional(SourcePlan),
};

const ImportInputSchema = Schema.toType(AuthoredPropertySchema).pipe(
	Schema.check(
		Schema.makeFilter((schema) => {
			const extension = Object.values(schema.fields)
				.map(unsupportedUploadFileExtension)
				.find((value) => value !== undefined);
			return extension === undefined
				? true
				: `Unsupported import upload file extension: ${extension}`;
		}),
	),
	Schema.check(rejectsOAuthConnectionFormats, serverUrlFieldsAreTopLevel),
	Schema.check(
		Schema.makeFilter((schema) =>
			schema.unknownKeys === "strict" &&
			Object.values(schema.fields).every((property) => !hasDynamicChoices(property)) &&
			Object.values(schema.fields).every(
				(property) => property.type === "string" || !hasUploadFormat(property),
			)
				? true
				: "Expected a strict import input schema with static choices and only top-level uploads",
		),
	),
);

const PluginImportExportHelp = strictStruct({
	docsUrl: Schema.optional(HttpUrl),
	steps: Schema.optional(Schema.Array(ManifestText).pipe(Schema.check(Schema.isMinLength(1)))),
}).pipe(
	Schema.check(
		Schema.makeFilter(
			(value) =>
				value.docsUrl !== undefined ||
				value.steps !== undefined ||
				"Expected import export help documentation or steps",
		),
	),
);

export const PluginImportSource = strictStruct({
	...PluginImportSourceFields,
	inputSchema: ImportInputSchema,
	exportHelp: Schema.optional(PluginImportExportHelp),
});

export type PluginImportSource = Schema.Schema.Type<typeof PluginImportSource>;

const PluginLifecycleOperation = Schema.Literals(["create", "delete", "update"]);

type PluginLifecycleOperation = Schema.Schema.Type<typeof PluginLifecycleOperation>;

export const PluginHookTarget = Schema.Union([
	strictStruct({
		owner: DeclaredDefinitionOwner,
		resource: Schema.Literal("entity"),
		operation: PluginLifecycleOperation,
		entitySchemaSlug: pluginManifestSlug,
	}),
	strictStruct({
		owner: DeclaredDefinitionOwner,
		resource: Schema.Literal("event"),
		operation: PluginLifecycleOperation,
		eventSchemaSlug: pluginManifestSlug,
		entitySchemaSlug: pluginManifestSlug,
	}),
	strictStruct({
		owner: DeclaredDefinitionOwner,
		operation: PluginLifecycleOperation,
		resource: Schema.Literal("relationship"),
		relationshipSchemaSlug: pluginManifestSlug,
	}),
	strictStruct({
		owner: SelfDefinitionOwner,
		entitySchemaSlug: pluginManifestSlug,
		operation: Schema.Literal("complete"),
		resource: Schema.Literal("provider-entity-import"),
	}),
	strictStruct({
		owner: SelfDefinitionOwner,
		operation: Schema.Literal("emit"),
		resource: Schema.Literal("signal"),
		signalSchemaSlug: pluginManifestSlug,
	}),
]);
export type PluginHookTarget = typeof PluginHookTarget.Type;
const hookFields = {
	slug: pluginManifestSlug,
	name: sandboxManifestString,
	scriptSlug: sandboxManifestSlug,
	metadata: Schema.optional(JsonValue),
	targets: Schema.Array(PluginHookTarget).pipe(Schema.check(Schema.isMinLength(1))),
	causationSources: Schema.optional(
		Schema.Array(AutomationSource).pipe(Schema.check(Schema.isMinLength(1))),
	),
};
export const PluginBeforeHook = strictStruct({
	...hookFields,
	stage: Schema.Literal("before"),
	batchFrequency: Schema.optional(Schema.Literals(["item", "once-per-subject"])),
	position: Schema.optional(
		Schema.Finite.pipe(Schema.check(Schema.makeFilter((n) => Number.isSafeInteger(n)))),
	),
}).pipe(
	Schema.check(
		Schema.makeFilter(
			(hook) =>
				(hook.targets.every(
					(target) =>
						target.owner.kind === "self" &&
						target.resource !== "signal" &&
						target.resource !== "provider-entity-import",
				) &&
					(hook.batchFrequency === undefined ||
						hook.targets.every((target) => target.resource === "event"))) ||
				"Before hooks require mutation targets on their own data; batch frequency requires only event targets",
		),
	),
);
export const PluginHook = Schema.Union([
	PluginBeforeHook,
	strictStruct({
		...hookFields,
		stage: Schema.Literal("after"),
		retry: Schema.optional(AutomationRetryPolicy),
		batchMaxItems: Schema.optional(safeBatchMaxItems),
		frequency: Schema.optional(Schema.Literals(["item", "batch"])),
		executionScope: Schema.optional(Schema.Literals(["user", "global"])),
	}).pipe(
		Schema.check(
			Schema.makeFilter(
				(hook) =>
					hook.targets.every((target) => target.owner.kind === "self") ||
					hook.executionScope === "user" ||
					"Hooks on kernel or dependency data require user execution scope",
			),
			Schema.makeFilter((hook) =>
				hook.batchMaxItems !== undefined && hook.frequency !== "batch"
					? "batchMaxItems requires batch frequency"
					: hook.frequency !== "batch" ||
						hook.targets.every(
							(target) =>
								target.resource === "entity" ||
								target.resource === "event" ||
								target.resource === "relationship",
						) ||
						"Batch hooks require entity, event or relationship targets",
			),
		),
	),
]);
export type PluginHook = typeof PluginHook.Type;
export const DEFAULT_POLICY_HOOK_POSITION = 1_000;

const PluginQueryFields = {
	title: Schema.NonEmptyString,
	description: Schema.NonEmptyString,
	entitlement: Schema.optional(Entitlement),
};

/** A declared query whose RyotQL document the kernel executes. */
const PublishedArgument = strictStruct({
	label: ManifestText,
	/** This choice decides what is measured, so it names the values and gives their unit. */
	measured: Schema.optional(Schema.Literal(true)),
	choices: Schema.NonEmptyArray(
		strictStruct({
			label: ManifestText,
			value: Schema.NonEmptyString,
			unit: Schema.optional(PublishedUnit),
		}),
	),
});
/** Arguments of a published number: `fixed` ones, choices offered to the owner, and one picked item. */
const PublishedNumbers = {
	label: ManifestText,
	fixed: Schema.optional(Schema.Record(Schema.NonEmptyString, JsonValue)),
	offered: Schema.optional(Schema.Record(Schema.NonEmptyString, PublishedArgument)),
	item: Schema.optional(
		strictStruct({ parameter: Schema.NonEmptyString, entitySchemaSlug: Schema.NonEmptyString }),
	),
};
export const PluginQueryPublishing = Schema.Union([
	/** Related items in order, such as the exercises of a routine, offered with the item they belong to. */
	strictStruct({
		label: ManifestText,
		kind: Schema.Literal("part"),
		output: Schema.NonEmptyString,
		parameter: Schema.NonEmptyString,
		about: Schema.Literals(["item", "owner"]),
		included: Schema.optional(Schema.Literal(true)),
		entitySchemaSlugs: Schema.NonEmptyArray(Schema.NonEmptyString),
	}),
	strictStruct({
		...PublishedNumbers,
		kind: Schema.Literal("totals"),
		measures: Schema.NonEmptyArray(
			strictStruct({
				label: ManifestText,
				key: Schema.NonEmptyString,
				output: Schema.NonEmptyString,
				unit: Schema.optional(PublishedUnit),
			}),
		),
	}),
	strictStruct({
		...PublishedNumbers,
		mark: PublishedMark,
		output: Schema.NonEmptyString,
		measure: Schema.NonEmptyString,
		kind: Schema.Literal("series"),
		category: Schema.NonEmptyString,
		unit: Schema.optional(PublishedUnit),
	}),
]);
export type PluginQueryPublishing = typeof PluginQueryPublishing.Type;

const publishedQueryIssue = (publishing: PluginQueryPublishing, document: PluginRyotQLDocument) => {
	const declared = (key: string) => document.parameters?.fields[key] !== undefined;
	if (publishing.kind === "part") {
		const output = document.queries[publishing.output]?.output;
		return output?.type === "rows" &&
			declared(publishing.parameter) &&
			output.fields.length === 2 &&
			["id", "name"].every((key) =>
				output.fields.some((field) => "key" in field && field.key === key),
			)
			? null
			: "A published part must bind one item and select only id and name";
	}
	const names = [
		...Object.keys(publishing.fixed ?? {}),
		...Object.keys(publishing.offered ?? {}),
		...(publishing.item === undefined ? [] : [publishing.item.parameter]),
	];
	if (!names.every(declared) || new Set(names).size !== names.length) {
		return "Published arguments must be declared once by the query";
	}
	const measured = (query: string, key: string) => {
		const output = document.queries[query]?.output;
		return output?.type === "aggregate" && output.measures.some((measure) => measure.key === key)
			? output
			: null;
	};
	if (publishing.kind === "totals") {
		return publishing.measures.every(({ key, output }) => {
			const aggregate = measured(output, key);
			return aggregate !== null && !aggregate.groupBy?.length;
		})
			? null
			: "Published totals must name ungrouped measures";
	}
	return measured(publishing.output, publishing.measure)?.groupBy?.some(
		(field) => field.key === publishing.category,
	)
		? null
		: "A published series must name a group and a measure";
};

const PluginDocumentQuery = strictStruct({
	...PluginQueryFields,
	document: PluginRyotQLDocument,
	kind: Schema.Literal("document"),
	publishing: Schema.optional(PluginQueryPublishing),
}).check(
	Schema.makeFilter(
		({ document, publishing }) => (publishing && publishedQueryIssue(publishing, document)) ?? true,
	),
);

const startingPointSection = { heading: Schema.optional(ManifestText) };
/** A page a person can start from. Sections name the plugin's own views, queries and item types. */
export const PluginStartingPoint = strictStruct({
	title: ManifestText,
	description: ManifestText,
	icon: Schema.NonEmptyString,
	sections: Schema.NonEmptyArray(
		Schema.Union([
			strictStruct({
				...startingPointSection,
				view: pluginManifestSlug,
				kind: Schema.Literal("list"),
				filter: Schema.optional(Filter),
				show: Schema.optional(ListLayout),
				sort: Schema.optional(Schema.NonEmptyString),
				limit: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
			}),
			strictStruct({
				...startingPointSection,
				kind: Schema.Literal("item"),
				entitySchemaSlug: Schema.NonEmptyString,
			}),
			strictStruct({
				...startingPointSection,
				query: Schema.NonEmptyString,
				kind: Schema.Literal("numbers"),
				arguments: Schema.optional(Schema.Record(Schema.NonEmptyString, JsonValue)),
			}),
		]),
	),
}).check(
	Schema.makeFilter(
		({ sections }) =>
			sections.filter(({ kind }) => kind === "item").length < 2 ||
			"A starting point can ask for one item",
	),
);
export type PluginStartingPoint = typeof PluginStartingPoint.Type;

/**
 * A declared query a `query` script computes; `ryot plugin build` derives it from `defineQuery`,
 * with the JSON schema of each named query's rows.
 */
export const PluginScriptQuery = strictStruct({
	...PluginQueryFields,
	kind: Schema.Literal("script"),
	scriptSlug: sandboxManifestSlug,
	parameters: PluginParameterSchema,
	result: Schema.Record(Schema.NonEmptyString, PluginOperationJsonSchema),
});

export type PluginScriptQuery = Schema.Schema.Type<typeof PluginScriptQuery>;

const PluginQuery = Schema.Union([PluginDocumentQuery, PluginScriptQuery]);

const PLUGIN_AGENT_INSTRUCTIONS_MAX_LENGTH = 2_000;

const PluginManifestAuthoredFields = {
	metadata: PluginMetadata,
	crons: Schema.Array(PluginCron),
	configSchema: PluginConfigSchema,
	httpRateLimits: PluginHttpRateLimits,
	savedViews: Schema.Array(PluginSavedView),
	client: Schema.optional(PluginClientEntry),
	httpOrigins: Schema.optional(PluginHttpOrigins),
	signalSchemas: Schema.Array(PluginSignalSchema),
	entitySchemas: Schema.Array(PluginEntitySchema),
	userBootstrap: Schema.Array(PluginUserBootstrap),
	dependencies: Schema.optional(PluginDependencies),
	relationshipSchemas: Schema.Array(PluginRelationshipSchema),
	memberships: Schema.optional(Schema.Array(PluginMembership)),
	userSettingsSchema: Schema.optional(PluginUserSettingsSchema),
	oauthProviders: Schema.optional(Schema.Array(PluginOAuthProvider)),
	calendarSources: Schema.optional(Schema.Array(PluginCalendarSource)),
	signalSchedules: Schema.optional(Schema.Array(PluginSignalSchedule)),
	queries: Schema.optional(Schema.Record(Schema.NonEmptyString, PluginDocumentQuery)),
	startingPoints: Schema.optional(Schema.Record(pluginManifestSlug, PluginStartingPoint)),
	agentInstructions: Schema.optional(
		Schema.NonEmptyString.check(Schema.isMaxLength(PLUGIN_AGENT_INSTRUCTIONS_MAX_LENGTH)),
	),
};

const AuthoredPluginManifestFields = strictStruct(PluginManifestAuthoredFields);

/** The Ryot release whose `ryot plugin build` wrote the manifest. */
const PluginManifestRelease = Schema.String.check(
	Schema.makeFilter((release) =>
		parseVersion(release) === undefined ? "Expected a Ryot release version" : true,
	),
);

/**
 * The manifest entries `ryot plugin build` derives from definitions and its own release; an authored
 * manifest declares none.
 */
const PluginManifestDerivedFields = {
	hooks: Schema.Array(PluginHook),
	folds: Schema.Array(PluginFold),
	ryotRelease: PluginManifestRelease,
	scripts: Schema.Array(PluginScript),
	workflows: Schema.Array(PluginWorkflow),
	providers: Schema.Array(PluginProvider),
	operations: Schema.Array(PluginOperation),
	importSources: Schema.Array(PluginImportSource),
	integrationProviders: Schema.Array(PluginIntegrationProvider),
};

export const DERIVED_MANIFEST_KEYS = Object.keys(PluginManifestDerivedFields);

const PluginManifestFields = strictStruct({
	...PluginManifestAuthoredFields,
	...PluginManifestDerivedFields,
	queries: Schema.optional(Schema.Record(Schema.NonEmptyString, PluginQuery)),
});

const hasValidHookTargets = (manifest: typeof PluginManifestFields.Type) => {
	if (new Set(manifest.hooks.map(({ slug }) => slug)).size !== manifest.hooks.length) {
		return false;
	}
	for (const hook of manifest.hooks) {
		for (const target of hook.targets) {
			if (target.owner.kind !== "self") {
				continue;
			}
			switch (target.resource) {
				case "event":
					if (
						!manifest.entitySchemas.some(
							(entity) =>
								entity.slug === target.entitySchemaSlug &&
								entity.eventSchemas.some(({ slug }) => slug === target.eventSchemaSlug),
						)
					) {
						return false;
					}
					break;
				case "entity":
				case "provider-entity-import":
					if (!manifest.entitySchemas.some(({ slug }) => slug === target.entitySchemaSlug)) {
						return false;
					}
					break;
				case "relationship":
					if (
						!manifest.relationshipSchemas.some(({ slug }) => slug === target.relationshipSchemaSlug)
					) {
						return false;
					}
					break;
				case "signal":
					if (!manifest.signalSchemas.some(({ slug }) => slug === target.signalSchemaSlug)) {
						return false;
					}
			}
		}
	}
	return manifest.signalSchemas.every((signal) =>
		manifest.hooks.some(
			(hook) =>
				hook.slug === signal.notificationHookSlug &&
				hook.stage === "after" &&
				hook.targets.some(
					(target) => target.resource === "signal" && target.signalSchemaSlug === signal.slug,
				),
		),
	);
};

/** Each fold's subject has no other fold, and a subject of the plugin's own is one of its entity schemas. */
const hasValidFoldSubjects = (manifest: typeof PluginManifestFields.Type) => {
	const subjects = manifest.folds.map(({ subject: { owner, entitySchemaSlug } }) =>
		identityTupleKey(
			owner.kind,
			owner.kind === "package" ? pluginPackageKey(owner) : null,
			entitySchemaSlug,
		),
	);
	return (
		new Set(subjects).size === subjects.length &&
		manifest.folds.every(
			({ subject }) =>
				subject.owner.kind !== "self" ||
				manifest.entitySchemas.some(({ slug }) => slug === subject.entitySchemaSlug),
		)
	);
};

const authoredPackageReferences = (
	manifest: Pick<typeof PluginManifestFields.Type, "queries"> &
		Partial<Pick<typeof PluginManifestFields.Type, "hooks" | "folds">> &
		Pick<
			typeof AuthoredPluginManifestFields.Type,
			"savedViews" | "entitySchemas" | "calendarSources" | "signalSchedules"
		>,
) => {
	const references: PluginPackageReference[] = [];
	const collect = (reference: PluginIdentityReference) => {
		if (reference.kind === "package") {
			references.push(reference);
		}
		return reference;
	};
	const documents = [
		...Object.values(manifest.queries ?? {}).flatMap((query) =>
			query.kind === "document" ? [query.document] : [],
		),
		...manifest.savedViews.flatMap(({ dataSources }) =>
			dataSources === null ? [] : [dataSources],
		),
		...[...(manifest.calendarSources ?? []), ...(manifest.signalSchedules ?? [])].map(({ query }) =>
			rowSourceDocument(query),
		),
	];
	for (const document of documents) {
		pluginIdentityReferences(document).forEach(collect);
	}
	const isSavedViewSubject = Schema.is(AuthoredSavedViewSubject);
	const owners = [
		...(manifest.hooks ?? []).flatMap(({ targets }) => targets.map(({ owner }) => owner)),
		...(manifest.folds ?? []).flatMap(({ events, subject, entityProperties }) =>
			[subject, ...events, ...entityProperties].map(({ owner }) => owner),
		),
		...manifest.savedViews.flatMap((view) =>
			view.renderer.kind === "kernel" &&
			"subject" in view.settings &&
			isSavedViewSubject(view.settings.subject)
				? view.settings.subject.schemas.map(({ owner }) => owner)
				: [],
		),
		...[...(manifest.calendarSources ?? []), ...(manifest.signalSchedules ?? [])].flatMap(
			({ subject }) => subject.schemas.map(({ owner }) => owner),
		),
	];
	for (const owner of owners) {
		if (owner.kind === "package") {
			references.push(owner);
		}
	}
	for (const { browse } of manifest.entitySchemas) {
		for (const field of browse?.fields ?? []) {
			if (field.kind === "value" || field.kind === "sort") {
				mapScalarExpression(field.expression, { reference: collect });
			}
			if (field.kind === "value" && field.sortExpression !== undefined) {
				mapScalarExpression(field.sortExpression, { reference: collect });
			}
		}
	}
	return references;
};

const declaredDependencies = Schema.makeFilter(
	(
		manifest: Parameters<typeof authoredPackageReferences>[0] &
			Pick<typeof AuthoredPluginManifestFields.Type, "dependencies">,
	) => {
		const declared = Object.values(manifest.dependencies ?? {});
		const undeclared = authoredPackageReferences(manifest).find(
			({ scope, packageId }) =>
				!declared.some(
					(dependency) => dependency.packageId === packageId && dependency.scope === scope,
				),
		);
		return (
			undeclared === undefined ||
			`Referenced ${undeclared.scope} package '${undeclared.packageId}' must be a declared dependency`
		);
	},
);

const hasValidGettingStarted = (
	manifest: Pick<
		typeof AuthoredPluginManifestFields.Type,
		"client" | "entitySchemas" | "relationshipSchemas"
	>,
) => {
	const steps = manifest.client?.gettingStarted ?? {};
	const slugs = {
		entity: manifest.entitySchemas.map(({ slug }) => slug),
		relationship: manifest.relationshipSchemas.map(({ slug }) => slug),
		event: manifest.entitySchemas.flatMap(({ eventSchemas }) =>
			eventSchemas.map(({ slug }) => slug),
		),
	};
	return Object.entries(steps).every(([slug, { opens, completedBy }]) => {
		if (!slugs[completedBy.kind].includes(completedBy.schemaSlug)) {
			return false;
		}
		if (opens.kind === "route") {
			return !opens.path.includes("$") && manifest.client?.routes?.[opens.path] !== undefined;
		}
		return opens.kind === "item"
			? opens.step !== slug && opens.step in steps
			: Object.keys(manifest.client?.trackers ?? {}).length > 0;
	});
};

const hasValidClientManifestReferences = (
	manifest: Pick<
		typeof AuthoredPluginManifestFields.Type,
		| "client"
		| "metadata"
		| "savedViews"
		| "entitySchemas"
		| "userSettingsSchema"
		| "relationshipSchemas"
	>,
) => {
	if (!hasValidGettingStarted(manifest)) {
		return false;
	}
	const clientExports = manifest.client?.exports ?? {};
	for (const { field, exportKind } of Object.values(CLIENT_SECTION_SLOTS)) {
		for (const section of Object.values(manifest.client?.[field] ?? {})) {
			if (clientExports[section.exportName]?.kind !== exportKind) {
				return false;
			}
		}
	}
	if (manifest.client !== undefined && Object.keys(clientExports).length === 0) {
		return false;
	}
	const libraries = new Set(
		manifest.entitySchemas.filter((schema) => schema.library).map((schema) => schema.slug),
	);
	const entitySchemaSlugs = new Set(manifest.entitySchemas.map(({ slug }) => slug));
	for (const [view, tracker] of Object.entries(manifest.client?.trackers ?? {})) {
		const page = manifest.savedViews.find(({ slug }) => slug === view);
		if (
			!page ||
			(tracker.providerSearch &&
				(page.renderer.kind !== "kernel" ||
					page.renderer.name !== "entity-browser" ||
					!Schema.is(AuthoredEntityBrowserSavedViewSettings)(page.settings) ||
					page.settings.subject.schemas.length !== 1 ||
					page.settings.subject.schemas[0].owner.kind !== "self" ||
					!libraries.has(page.settings.subject.schemas[0].slug))) ||
			(tracker.capturePath !== undefined &&
				(tracker.providerSearch ||
					!tracker.capturePath.startsWith("/") ||
					tracker.capturePath.includes("$") ||
					!manifest.client?.routes?.[tracker.capturePath])) ||
			tracker.search.some((slug) => !entitySchemaSlugs.has(slug))
		) {
			return false;
		}
	}
	for (const [entitySchemaSlug, registrations] of Object.entries(manifest.client?.entities ?? {})) {
		if (
			registrations.presentation !== undefined &&
			(presentationDeclarationIssue(registrations.presentation) !== null ||
				(registrations.presentation.settings && manifest.userSettingsSchema === undefined))
		) {
			return false;
		}
		if (
			(registrations.gridPresentation !== undefined ||
				registrations.listPresentation !== undefined) &&
			registrations.presentation === undefined
		) {
			return false;
		}
		if (!entitySchemaSlugs.has(entitySchemaSlug)) {
			return false;
		}
		if (
			registrations.detailPage !== undefined &&
			clientExports[registrations.detailPage]?.kind !== "page"
		) {
			return false;
		}
		if (
			registrations.createRoute !== undefined &&
			manifest.client?.routes?.[registrations.createRoute] === undefined
		) {
			return false;
		}
		for (const exportName of [registrations.gridPresentation, registrations.listPresentation]) {
			if (exportName !== undefined && clientExports[exportName]?.kind !== "presentation") {
				return false;
			}
		}
	}
	for (const page of Object.values(manifest.client?.collectionPages ?? {})) {
		if (
			manifest.client?.routes?.[page.route] === undefined ||
			!page.route.split("/").includes(COLLECTION_PAGE_ROUTE_PARAM) ||
			!page.entitySchemaSlugs.every((slug) => entitySchemaSlugs.has(slug))
		) {
			return false;
		}
	}
	for (const exportName of [
		...Object.values(manifest.client?.routes ?? {}),
		...(manifest.client?.notFoundPage === undefined ? [] : [manifest.client.notFoundPage]),
	]) {
		if (clientExports[exportName]?.kind !== "page") {
			return false;
		}
	}
	if (
		manifest.client !== undefined &&
		manifest.client.homeView !== null &&
		!manifest.savedViews.some((view) => view.slug === manifest.client?.homeView)
	) {
		return false;
	}
	for (const view of manifest.savedViews) {
		if (
			view.renderer.kind === "plugin" &&
			clientExports[view.renderer.exportName]?.kind !== "page"
		) {
			return false;
		}
	}
	return true;
};

const hasValidOAuthProviders = (
	manifest: Pick<typeof AuthoredPluginManifestFields.Type, "configSchema" | "oauthProviders">,
) => {
	const oauthProviders = manifest.oauthProviders ?? [];
	const oauthProviderSlugs = new Set(oauthProviders.map(({ slug }) => slug));
	if (oauthProviderSlugs.size !== oauthProviders.length) {
		return false;
	}
	for (const provider of oauthProviders) {
		const clientId = manifest.configSchema.fields[provider.clientIdConfigKey];
		const clientSecret = manifest.configSchema.fields[provider.clientSecretConfigKey];
		if (
			provider.clientIdConfigKey === provider.clientSecretConfigKey ||
			clientId?.type !== "string" ||
			clientSecret?.type !== "string" ||
			clientSecret.secret !== true
		) {
			return false;
		}
	}
	return true;
};

const hasValidIntegrationProviderConnections = (
	manifest: Pick<typeof PluginManifestFields.Type, "oauthProviders" | "integrationProviders">,
) => {
	const oauthProviderSlugs = new Set((manifest.oauthProviders ?? []).map(({ slug }) => slug));
	return manifest.integrationProviders.every((integrationProvider) =>
		Object.values(integrationProvider.settingsSchema.fields).every(
			(field) =>
				field.type !== "string" ||
				field.format?.kind !== "oauth-connection" ||
				oauthProviderSlugs.has(field.format.provider),
		),
	);
};

const uniqueSlugs = (declarations: readonly { readonly slug: string }[]) =>
	new Set(declarations.map(({ slug }) => slug)).size === declarations.length;

const hasValidCalendarSource = ({
	art,
	done,
	opens,
	query,
	caption,
	startAt,
	subject,
}: PluginCalendarSource) => {
	const projected = rowSourceProjectedKeys(query);
	return (
		rowSourceAliases(query).has(subject.entityAlias) &&
		[startAt, art, done, opens, ...Object.values(caption?.params ?? {})].every(
			(key) => key === undefined || projected.has(key),
		)
	);
};

const hasValidSignalSchedule = (
	{ query, dueAt, signal, subject, freshness, occurrence, properties }: PluginSignalSchedule,
	signalSchemas: ReadonlyArray<PluginSignalSchema>,
) => {
	const projected = rowSourceProjectedKeys(query);
	return (
		rowSourceAliases(query).has(subject.entityAlias) &&
		signalSchemas.some(
			({ slug, audiencePolicy }) => slug === signal && audiencePolicy.kind === "actor",
		) &&
		[dueAt, occurrence, freshness?.confirmedAt, ...Object.values(properties)].every(
			(key) => key === undefined || projected.has(key),
		)
	);
};

const hasValidRestriction = ({
	restriction,
	propertiesSchema,
}: Pick<PluginEntitySchema, "restriction" | "propertiesSchema">) =>
	restriction === undefined ||
	(propertiesSchema.fields[restriction.property]?.type === "boolean" &&
		(restriction.retainedProperties ?? []).every(
			(key) => key !== restriction.property && Object.hasOwn(propertiesSchema.fields, key),
		));

const hasValidEditorFields = ({
	editor,
	propertiesSchema: { fields },
}: Pick<PluginEntitySchema, "editor" | "propertiesSchema">) => {
	const providerFields = editor?.providerFields ?? [];
	return (
		(editor?.leadingFields ?? []).every(
			(key) => Object.hasOwn(fields, key) && !providerFields.includes(key),
		) &&
		providerFields.every(
			(key) => fields[key] !== undefined && fields[key].validation?.required !== true,
		)
	);
};

const hasValidLocalDeclarations = (
	manifest: Omit<typeof AuthoredPluginManifestFields.Type, "queries">,
) => {
	const calendarSources = manifest.calendarSources ?? [];
	const signalSchedules = manifest.signalSchedules ?? [];
	if (
		![
			manifest.entitySchemas,
			manifest.relationshipSchemas,
			manifest.signalSchemas,
			manifest.savedViews,
			calendarSources,
			signalSchedules,
			manifest.crons,
		].every(uniqueSlugs) ||
		!calendarSources.every(hasValidCalendarSource) ||
		!signalSchedules.every((schedule) => hasValidSignalSchedule(schedule, manifest.signalSchemas))
	) {
		return false;
	}
	const entities = new Set(manifest.entitySchemas.map(({ slug }) => slug));
	const relationships = new Set(manifest.relationshipSchemas.map(({ slug }) => slug));
	const hasValidEditor = ({ slug, editor }: Pick<PluginEntitySchema, "slug" | "editor">) =>
		editor === undefined ||
		(new Set(editor.relationships.map((relationship) => relationship.slug)).size ===
			editor.relationships.length &&
			editor.relationships.every((declared) =>
				manifest.relationshipSchemas.some(
					(relationship) =>
						relationship.slug === declared.slug &&
						relationship[`${relationshipEnds(declared.direction).anchor}EntitySchemaSlug`] === slug,
				),
			));
	return (
		manifest.entitySchemas.every(hasValidEditor) &&
		manifest.entitySchemas.every(hasValidRestriction) &&
		manifest.entitySchemas.every(hasValidEditorFields) &&
		manifest.entitySchemas.every(
			({ library, eventSchemas }) =>
				library === undefined ||
				library.entryActions.every(
					({ eventSchemaSlug }) =>
						eventSchemaSlug === null || eventSchemas.some(({ slug }) => slug === eventSchemaSlug),
				),
		) &&
		manifest.entitySchemas.every(({ eventSchemas }) => uniqueSlugs(eventSchemas)) &&
		manifest.relationshipSchemas.every(
			({ sourceEntitySchemaSlug, targetEntitySchemaSlug }) =>
				(sourceEntitySchemaSlug === null || entities.has(sourceEntitySchemaSlug)) &&
				(targetEntitySchemaSlug === null || entities.has(targetEntitySchemaSlug)),
		) &&
		manifest.signalSchemas.every(
			({ audiencePolicy }) =>
				audiencePolicy.kind === "actor" || relationships.has(audiencePolicy.relationshipSchemaSlug),
		)
	);
};

const hasValidAuthoredPluginManifestReferences = (
	manifest: Omit<typeof AuthoredPluginManifestFields.Type, "queries">,
) => {
	const configEnvironmentKeys = Object.keys(manifest.configSchema.fields).map((key) =>
		pluginConfigEnvironmentKey(manifest.metadata.packageId, key),
	);
	return (
		hasValidLocalDeclarations(manifest) &&
		hasValidClientManifestReferences(manifest) &&
		hasValidOAuthProviders(manifest) &&
		new Set(configEnvironmentKeys).size === configEnvironmentKeys.length &&
		uniqueSlugs(manifest.userBootstrap)
	);
};

/** Every rate-limited origin and OAuth token endpoint is one of the origins the plugin declares. */
const declaresHttpOrigins = Schema.makeFilter(
	(
		manifest: Pick<
			typeof AuthoredPluginManifestFields.Type,
			"httpOrigins" | "httpRateLimits" | "oauthProviders"
		>,
	) => {
		const declared = manifest.httpOrigins ?? [];
		const isDeclared = (origin: string) =>
			declared.some((entry) => httpOriginAllows(entry, origin));
		for (const { key, origins } of manifest.httpRateLimits) {
			const undeclared = origins.find((origin) => !isDeclared(origin));
			if (undeclared !== undefined) {
				return `HTTP rate limit ${key} names ${undeclared}, which httpOrigins does not list`;
			}
		}
		for (const { slug, tokenUrl } of manifest.oauthProviders ?? []) {
			const origin = httpRequestOrigin(tokenUrl);
			if (origin === null || !isDeclared(origin)) {
				return `OAuth provider ${slug} has a token URL whose origin httpOrigins does not list`;
			}
		}
		return true;
	},
);

export const AuthoredPluginManifest = AuthoredPluginManifestFields.pipe(
	Schema.check(declaredDependencies),
	Schema.check(declaresHttpOrigins),
	Schema.check(
		Schema.makeFilter(
			(manifest) =>
				hasValidAuthoredPluginManifestReferences(manifest) ||
				"Expected valid plugin config, schema, client, and OAuth provider references",
		),
	),
);

export type AuthoredPluginManifest = Schema.Schema.Type<typeof AuthoredPluginManifest>;

const acceptsNumericAction = (input: PluginOperationJsonSchema) => {
	const variants = input["anyOf"];
	const candidates = isUnknownArray(variants) ? variants : [input];
	return candidates.some((variant) => {
		if (!isObjectRecord(variant) || variant["type"] !== "object") {
			return false;
		}
		const properties = variant["properties"];
		const required = variant["required"];
		if (!isObjectRecord(properties) || !isUnknownArray(required)) {
			return false;
		}
		const fields = ["value", "optionId", "occurredAt", "submittedAt", "submissionId"];
		return (
			required.every((key) => typeof key === "string" && fields.includes(key)) &&
			fields.every((key) => {
				const property = properties[key];
				return (
					isObjectRecord(property) && property["type"] === (key === "value" ? "number" : "string")
				);
			})
		);
	});
};

const hasValidPluginManifestReferences = (manifest: typeof PluginManifestFields.Type) => {
	const operationSlugs = new Set(manifest.operations.map(({ slug }) => slug));
	if (
		manifest.entitySchemas.some(({ library }) =>
			library?.bulkActions?.some(({ operationSlug }) => !operationSlugs.has(operationSlug)),
		)
	) {
		return false;
	}
	for (const tracker of Object.values(manifest.client?.trackers ?? {})) {
		if (
			tracker.action &&
			!manifest.operations.some((op) => op.slug === tracker.action && op.numericAction)
		) {
			return false;
		}
	}
	if (
		!hasValidAuthoredPluginManifestReferences(manifest) ||
		!hasValidHookTargets(manifest) ||
		!hasValidFoldSubjects(manifest) ||
		!hasValidIntegrationProviderConnections(manifest) ||
		manifest.operations.some((operation) => {
			if (!operation.numericAction) {
				return false;
			}
			const { rows, query } = operation.numericAction;
			const source = manifest.queries?.[query];
			if (source?.kind !== "document") {
				return true;
			}
			const output = source.document.queries[rows]?.output;
			return (
				output?.type !== "rows" ||
				!["id", "name", "unit"].every((key) =>
					output.fields.some((field) => "key" in field && field.key === key),
				) ||
				!acceptsNumericAction(operation.input)
			);
		})
	) {
		return false;
	}
	const entitySchemaSlugs = new Set(manifest.entitySchemas.map(({ slug }) => slug));
	const scriptSlugs = new Set(manifest.scripts.map(({ slug }) => slug));
	const workflowSlugs = new Set(manifest.workflows.map(({ slug }) => slug));
	const providerSlugs = new Set(manifest.providers.map(({ slug }) => slug));
	const configKeys = new Set(Object.keys(manifest.configSchema.fields));
	const requiredConfigKeys = [
		...manifest.scripts.flatMap(({ requiredPluginConfigKeys }) => requiredPluginConfigKeys),
		...manifest.scripts.flatMap(({ optionalPluginConfigKeys }) => optionalPluginConfigKeys),
	];
	if (
		!requiredConfigKeys.every((key) => configKeys.has(key)) ||
		![
			manifest.operations,
			manifest.scripts,
			manifest.providers,
			manifest.workflows,
			manifest.importSources,
			manifest.integrationProviders,
		].every(uniqueSlugs) ||
		!manifest.providers.every(({ rootEntitySchemaSlug }) =>
			entitySchemaSlugs.has(rootEntitySchemaSlug),
		)
	) {
		return false;
	}
	if (manifest.importSources.some(({ workflowSlug }) => !workflowSlugs.has(workflowSlug))) {
		return false;
	}
	if (
		manifest.workflows.some(
			(workflow) =>
				manifest.scripts.find(({ slug }) => slug === workflow.scriptSlug)?.kind !== "workflow",
		)
	) {
		return false;
	}
	if (
		Object.values(manifest.queries ?? {}).some(
			(query) =>
				query.kind === "script" &&
				manifest.scripts.find(({ slug }) => slug === query.scriptSlug)?.kind !== "query",
		)
	) {
		return false;
	}
	if (
		manifest.folds.some(
			(fold) => manifest.scripts.find(({ slug }) => slug === fold.scriptSlug)?.kind !== "fold",
		)
	) {
		return false;
	}
	if (
		manifest.userBootstrap.some(
			(entry) =>
				"scriptSlug" in entry &&
				manifest.scripts.find(({ slug }) => slug === entry.scriptSlug)?.kind !== "operation",
		)
	) {
		return false;
	}
	if (
		manifest.hooks.some((hook) => {
			const script = manifest.scripts.find(({ slug }) => slug === hook.scriptSlug);
			if (script?.kind !== "automation") {
				return true;
			}
			const externalEffects = hasReachableExternalEffects(manifest, script.slug);
			if (hook.stage === "before") {
				return (
					script.automationType !== "policy" ||
					hook.targets.some((target) => {
						if (
							target.resource !== "entity" &&
							target.resource !== "event" &&
							target.resource !== "relationship"
						) {
							return true;
						}
						return script.inputProjection[target.resource] === undefined;
					}) ||
					script.capabilities.some(
						(capability) => !POLICY_SAFE_SANDBOX_CAPABILITIES.some((safe) => safe === capability),
					)
				);
			}
			return (
				script.automationType !== "automation" ||
				hook.targets.some((target) => {
					const projectionKey =
						target.resource === "provider-entity-import" ? "providerEntityImport" : target.resource;
					return script.inputProjection[projectionKey] === undefined;
				}) ||
				((hook.retry?.maxAttempts ?? 1) > 1 &&
					externalEffects !== false &&
					hook.retry?.externalIdempotency !== "run-id")
			);
		})
	) {
		return false;
	}

	const providerScripts = manifest.scripts.filter((script) => script.kind === "provider");
	if (
		providerScripts.length !== manifest.providers.length ||
		!providerScripts.every(({ slug }) => providerSlugs.has(slug)) ||
		manifest.scripts.some(
			(script) =>
				script.kind === "operation" &&
				script.providerSlug !== undefined &&
				!providerSlugs.has(script.providerSlug),
		)
	) {
		return false;
	}
	const declaresProperties = (schemaSlug: string, keys: ReadonlyArray<string>) => {
		const entitySchema = manifest.entitySchemas.find(({ slug }) => slug === schemaSlug);
		return (
			entitySchema !== undefined &&
			keys.every((key) => Object.hasOwn(entitySchema.propertiesSchema.fields, key))
		);
	};
	for (const script of providerScripts) {
		if (
			![script.translationInputs, script.assetInputs].every(
				(entityInputs) =>
					entityInputs === undefined ||
					Object.entries(entityInputs).every(([schemaSlug, keys]) =>
						declaresProperties(schemaSlug, keys),
					),
			) ||
			(script.searchOptionsSchema !== undefined &&
				Object.values(script.searchOptionsSchema.fields).some(hasDynamicChoices) &&
				!script.providerOperations.includes("search-options"))
		) {
			return false;
		}
		const provider = manifest.providers.find(({ slug }) => slug === script.slug);
		for (const [schemaSlug, input] of Object.entries(script.relatedInputs ?? {})) {
			if (
				schemaSlug === provider?.rootEntitySchemaSlug ||
				!declaresProperties(schemaSlug, input.properties) ||
				!input.groups.every((group) =>
					manifest.relationshipSchemas.some(
						(relationship) =>
							relationship.slug === group.relationshipSchemaSlug &&
							relationship[`${relationshipEnds(group.direction).anchor}EntitySchemaSlug`] ===
								schemaSlug,
					),
				)
			) {
				return false;
			}
		}
	}

	const referencedScriptSlugs = [
		...manifest.userBootstrap.flatMap((entry) => ("scriptSlug" in entry ? [entry.scriptSlug] : [])),
		...manifest.crons.map(({ scriptSlug }) => scriptSlug),
		...manifest.operations.map(({ scriptSlug }) => scriptSlug),
		...manifest.workflows.map(({ scriptSlug }) => scriptSlug),
		...manifest.hooks.map(({ scriptSlug }) => scriptSlug),
		...manifest.integrationProviders.flatMap((provider) =>
			provider.lot === "push" ? [] : [provider.scriptSlug],
		),
	];

	return (
		referencedScriptSlugs.every((scriptSlug) => scriptSlugs.has(scriptSlug)) &&
		hasValidExecutableDependencies(manifest)
	);
};

const declaresPageRecognition = Schema.makeFilter((manifest: typeof PluginManifestFields.Type) => {
	const invalid = manifest.integrationProviders.find(
		(provider) =>
			provider.lot === "browser" &&
			provider.recognize !== undefined &&
			!manifest.scripts.some(
				({ slug, kind }) => slug === provider.recognize && kind === "page-recognition",
			),
	);
	return (
		invalid === undefined ||
		`Integration provider ${invalid.slug} must recognize pages with a page recognition of this plugin`
	);
});

export const PluginManifest = PluginManifestFields.pipe(
	Schema.check(declaredDependencies),
	Schema.check(declaresPageRecognition),
	Schema.check(declaresHttpOrigins),
	Schema.check(
		Schema.makeFilter(
			(manifest) =>
				hasValidPluginManifestReferences(manifest) ||
				"Expected valid plugin config, provider, and script references",
		),
	),
);

export type PluginManifest = Schema.Schema.Type<typeof PluginManifest>;

const ServerUrlFieldKeys = Schema.Array(Schema.String);

/**
 * Where a plugin's scripts may send HTTP requests: the origins it declares, and the servers people
 * enter in the server URL fields of its configuration, integration settings and import inputs, by
 * integration provider and import source slug.
 */
export const PluginNetworkAccess = Schema.Struct({
	origins: Schema.Array(Schema.String),
	/** Origins only the runs of the provider each key names call. */
	scriptOrigins: Schema.Record(Schema.String, Schema.Array(Schema.String)),
	serverUrlFields: Schema.Struct({
		config: ServerUrlFieldKeys,
		importSources: Schema.Record(Schema.String, ServerUrlFieldKeys),
		integrationProviders: Schema.Record(Schema.String, ServerUrlFieldKeys),
	}),
});

export type PluginNetworkAccess = typeof PluginNetworkAccess.Type;

const serverUrlFieldsBySlug = (
	declarations: ReadonlyArray<{ readonly slug: string; readonly schema: PropertySchema<unknown> }>,
) =>
	Object.fromEntries(
		declarations.flatMap(({ slug, schema }) => {
			const keys = serverUrlFieldKeys(schema);
			return keys.length === 0 ? [] : [[slug, keys]];
		}),
	);

export const pluginNetworkAccess = (
	manifest: Pick<
		PluginManifest,
		"scripts" | "httpOrigins" | "configSchema" | "importSources" | "integrationProviders"
	>,
): PluginNetworkAccess => ({
	origins: manifest.httpOrigins ?? [],
	scriptOrigins: Object.fromEntries(
		manifest.scripts.flatMap((script) =>
			script.kind === "provider" && script.httpOrigins !== undefined
				? [[script.slug, script.httpOrigins]]
				: [],
		),
	),
	serverUrlFields: {
		config: serverUrlFieldKeys(manifest.configSchema),
		importSources: serverUrlFieldsBySlug(
			manifest.importSources.map(({ slug, inputSchema }) => ({ slug, schema: inputSchema })),
		),
		integrationProviders: serverUrlFieldsBySlug(
			manifest.integrationProviders.map(({ slug, settingsSchema }) => ({
				slug,
				schema: settingsSchema,
			})),
		),
	},
});

type PluginManifestSource = Omit<AuthoredPluginManifest, "client"> & {
	readonly client?: typeof PluginClientSource.Type;
};

export const definePlugin = <const Manifest extends PluginManifestSource>(
	manifest: Manifest & Record<Exclude<keyof Manifest, keyof PluginManifestSource>, never>,
) => manifest;

/** A built manifest, whose derived entries and provider search options carry display text too. */
export type ManifestTextSource = ManifestTextFields & {
	readonly operations?: PluginManifest["operations"];
	readonly entitySchemas: AuthoredPluginManifest["entitySchemas"];
};

/** A kernel message embedded by a kernel-provided PropertySchema building block. */
type ManifestKernelMessageUse = { readonly path: string; readonly message: Message };

type ManifestTextFields = Omit<PluginManifest, "operations" | "ryotRelease" | "entitySchemas">;

/** A manifest text and the argument names its message must declare exactly, none when absent. */
type ManifestTextUse = {
	readonly path: string;
	readonly text: ManifestText;
	readonly arguments?: ReadonlyArray<string>;
};

type AuthoredTextUse = {
	readonly path: string;
	readonly text: AuthoredSchemaText;
	readonly arguments?: ReadonlyArray<string>;
};

const schemaTexts = (path: string, schema: undefined | AuthoredPropertySchema) =>
	schema === undefined
		? []
		: propertySchemaTexts(schema).map((use) => ({ text: use.text, path: `${path}.${use.path}` }));

function* startingPointTexts(
	points: ManifestTextSource["startingPoints"],
): Generator<AuthoredTextUse> {
	for (const [slug, point] of Object.entries(points ?? {})) {
		const path = `startingPoints.${slug}`;
		yield { text: point.title, path: `${path}.title` };
		yield { text: point.description, path: `${path}.description` };
		for (const [index, { heading }] of point.sections.entries()) {
			if (heading !== undefined) {
				yield { text: heading, path: `${path}.sections.${index}.heading` };
			}
		}
	}
}

function* publishedQueryTexts(queries: ManifestTextSource["queries"]): Generator<AuthoredTextUse> {
	for (const [name, query] of Object.entries(queries ?? {})) {
		if (query.kind !== "document" || !query.publishing) {
			continue;
		}
		const { publishing } = query;
		const path = `queries.${name}.publishing`;
		yield { path: `${path}.label`, text: publishing.label };
		if (publishing.kind === "part") {
			continue;
		}
		if (publishing.kind === "totals") {
			for (const { key, label } of publishing.measures) {
				yield { text: label, path: `${path}.measures.${key}.label` };
			}
		}
		for (const [key, { label, choices }] of Object.entries(publishing.offered ?? {})) {
			yield { text: label, path: `${path}.offered.${key}.label` };
			for (const choice of choices) {
				yield { text: choice.label, path: `${path}.offered.${key}.choices.${choice.value}` };
			}
		}
	}
}

/** Every display text of a manifest with its path, so builds and ingestion can check catalog keys. */
const manifestTextUses = (manifest: ManifestTextSource): ReadonlyArray<AuthoredTextUse> => [
	{ path: "metadata.name", text: manifest.metadata.name },
	...schemaTexts("configSchema", manifest.configSchema),
	...schemaTexts("userSettingsSchema", manifest.userSettingsSchema),
	{ path: "metadata.description", text: manifest.metadata.description },
	...manifest.entitySchemas.flatMap((entitySchema) => [
		...(entitySchema.library?.bulkActions ?? []).flatMap(({ key, label, warning }) => {
			const path = `entitySchemas.${entitySchema.slug}.library.bulkActions.${key}`;
			const uses = [{ text: label, path: `${path}.label` }];
			return warning ? uses.concat({ text: warning, path: `${path}.warning` }) : uses;
		}),
		...(entitySchema.library?.entryActions ?? []).map(({ label }, index) => ({
			text: label,
			path: `entitySchemas.${entitySchema.slug}.library.entryActions.${index}.label`,
		})),
		...(entitySchema.restriction
			? [
					{
						text: entitySchema.restriction.label,
						path: `entitySchemas.${entitySchema.slug}.restriction.label`,
					},
				]
			: []),
		...(entitySchema.editor?.createTitle
			? [
					{
						text: entitySchema.editor.createTitle,
						path: `entitySchemas.${entitySchema.slug}.editor.createTitle`,
					},
				]
			: []),
		...(entitySchema.editor?.relationships ?? []).flatMap(({ name, slug }) =>
			name
				? [
						{
							text: name,
							path: `entitySchemas.${entitySchema.slug}.editor.relationships.${slug}.name`,
						},
					]
				: [],
		),
		{ text: entitySchema.name, path: `entitySchemas.${entitySchema.slug}.name` },
		...schemaTexts(
			`entitySchemas.${entitySchema.slug}.propertiesSchema`,
			entitySchema.propertiesSchema,
		),
		...entitySchema.eventSchemas.flatMap((eventSchema) => {
			const path = `entitySchemas.${entitySchema.slug}.eventSchemas.${eventSchema.slug}`;
			return [
				{ path: `${path}.name`, text: eventSchema.name },
				...(eventSchema.history?.totalName === undefined
					? []
					: [{ path: `${path}.history.totalName`, text: eventSchema.history.totalName }]),
				...(eventSchema.history?.together === undefined
					? []
					: [
							{
								arguments: ["count"],
								path: `${path}.history.together.text`,
								text: eventSchema.history.together.text,
							},
						]),
				...(eventSchema.history?.sentences ?? []).map(({ text, params }, index) => ({
					text,
					arguments: Object.keys(params),
					path: `${path}.history.sentences.${index}.text`,
				})),
				...schemaTexts(`${path}.propertiesSchema`, eventSchema.propertiesSchema),
				...schemaTexts(
					`${path}.projection.propertiesSchema`,
					eventSchema.projection?.propertiesSchema,
				),
			];
		}),
		...(entitySchema.browse?.fields ?? []).flatMap((field) =>
			authoredBrowseFieldTexts(field).map(({ path, text }) => ({
				text,
				path: `entitySchemas.${entitySchema.slug}.browse.fields.${field.key}.${path}`,
			})),
		),
	]),
	...manifest.relationshipSchemas.flatMap(({ slug, name, projection, propertiesSchema }) => [
		{ text: name, path: `relationshipSchemas.${slug}.name` },
		...schemaTexts(`relationshipSchemas.${slug}.propertiesSchema`, propertiesSchema),
		...schemaTexts(
			`relationshipSchemas.${slug}.projection.propertiesSchema`,
			projection?.propertiesSchema,
		),
	]),
	...manifest.signalSchemas.flatMap(({ slug, name, propertiesSchema }) => [
		{ text: name, path: `signalSchemas.${slug}.name` },
		...schemaTexts(`signalSchemas.${slug}.propertiesSchema`, propertiesSchema),
	]),
	...manifest.scripts.flatMap((script) =>
		script.kind === "provider"
			? schemaTexts(`scripts.${script.slug}.searchOptionsSchema`, script.searchOptionsSchema)
			: [],
	),
	...manifest.savedViews.flatMap((view) => [
		{ text: view.name, path: `savedViews.${view.slug}.name` },
		...authoredSavedViewTexts(view).map(({ path, text }) => ({
			text,
			path: `savedViews.${view.slug}.${path}`,
		})),
		...schemaTexts(`savedViews.${view.slug}.dataSources.parameters`, view.dataSources?.parameters),
	]),
	...Object.entries(manifest.queries ?? {}).flatMap(([name, query]) =>
		query.kind === "document"
			? schemaTexts(`queries.${name}.document.parameters`, query.document.parameters)
			: schemaTexts(`queries.${name}.parameters`, query.parameters),
	),
	...publishedQueryTexts(manifest.queries),
	...startingPointTexts(manifest.startingPoints),
	...(manifest.operations ?? []).flatMap((operation) =>
		operation.numericAction
			? [
					{
						text: operation.numericAction.title,
						path: `operations.${operation.slug}.numericAction.title`,
					},
				]
			: [],
	),
	...(manifest.calendarSources ?? []).map(({ slug, name }) => ({
		text: name,
		path: `calendarSources.${slug}.name`,
	})),
	...(manifest.calendarSources ?? []).flatMap(({ slug, caption }) =>
		caption === undefined
			? []
			: [
					{
						text: caption.text,
						arguments: Object.keys(caption.params),
						path: `calendarSources.${slug}.caption.text`,
					},
				],
	),
	...(manifest.calendarSources ?? []).flatMap(({ slug, together }) =>
		together === undefined
			? []
			: [
					{
						text: together.text,
						arguments: ["count"],
						path: `calendarSources.${slug}.together.text`,
					},
				],
	),
	...manifest.providers.map(({ slug, name }) => ({ text: name, path: `providers.${slug}.name` })),
	...manifest.integrationProviders.flatMap(({ slug, name, description, settingsSchema }) => [
		{ text: name, path: `integrationProviders.${slug}.name` },
		{ text: description, path: `integrationProviders.${slug}.description` },
		...schemaTexts(`integrationProviders.${slug}.settingsSchema`, settingsSchema),
	]),
	...(manifest.oauthProviders ?? []).map(({ slug, name }) => ({
		text: name,
		path: `oauthProviders.${slug}.name`,
	})),
	...manifest.importSources.flatMap(({ slug, name, exportHelp, inputSchema, description }) => [
		{ text: name, path: `importSources.${slug}.name` },
		{ text: description, path: `importSources.${slug}.description` },
		...schemaTexts(`importSources.${slug}.inputSchema`, inputSchema),
		...(exportHelp?.steps ?? []).map((text, index) => ({
			text,
			path: `importSources.${slug}.exportHelp.steps.${index}`,
		})),
	]),
	...Object.entries(manifest.client?.exports ?? {}).flatMap(([name, entry]) =>
		entry.kind === "page"
			? schemaTexts(`client.exports.${name}.settingsSchema`, entry.settingsSchema)
			: [],
	),
	...Object.entries(manifest.client?.collectionPages ?? {}).map(([slug, { label }]) => ({
		text: label,
		path: `client.collectionPages.${slug}.label`,
	})),
	...Object.values(CLIENT_SECTION_SLOTS).flatMap(({ field }) =>
		Object.entries(manifest.client?.[field] ?? {}).map(([slug, { name }]) => ({
			text: name,
			path: `client.${field}.${slug}.name`,
		})),
	),
	...Object.entries(manifest.client?.gettingStarted ?? {}).flatMap(([slug, { title, action }]) => [
		{ text: title, path: `client.gettingStarted.${slug}.title` },
		{ text: action, path: `client.gettingStarted.${slug}.action` },
	]),
	...(manifest.client?.assistantStarters ?? []).map((text, index) => ({
		text,
		path: `client.assistantStarters.${index}`,
	})),
];

export const manifestTexts = (manifest: ManifestTextSource): ReadonlyArray<ManifestTextUse> =>
	manifestTextUses(manifest).flatMap((use) =>
		"namespace" in use.text ? [] : [{ ...use, text: use.text }],
	);

export const manifestKernelMessages = (
	manifest: ManifestTextSource,
): ReadonlyArray<ManifestKernelMessageUse> =>
	manifestTextUses(manifest).flatMap(({ path, text }) =>
		"namespace" in text ? [{ path, message: text }] : [],
	);
