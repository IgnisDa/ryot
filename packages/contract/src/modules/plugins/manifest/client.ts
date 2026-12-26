import { canonicalRelativePosixPathIssue } from "@ryot-io/ts-utils/path";
import { Schema } from "effect";

import { strictStruct } from "../../../schema/utils";
import { FieldSelection, Include } from "../../ryotql/authored";
import { ManifestText } from "../manifest-text";
import { PublishingProjection } from "../presentation";
import { pluginManifestSlug, pluginManifestSlugKeys } from "./primitives";
import { PluginPropertySchema } from "./property-schemas";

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

const PluginClientExports = Schema.Record(Schema.String, PluginClientExport).pipe(
	Schema.check(pluginManifestSlugKeys),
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

export const COLLECTION_PAGE_ROUTE_PARAM = "$collectionId";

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
