import { DisplayText } from "@ryot-app/i18n/message";
import { Schema } from "effect";

import { PluginPackageId, SavedViewId } from "../../schema/brands";
import { JsonValue } from "../../schema/json";
import { strictStruct } from "../../schema/utils";
import { AssetLocator } from "../assets/schemas";
import {
	AuthoredProviderLibraryMembership,
	ProviderLibraryMembership,
} from "../entity-providers/schemas";
import { Filter } from "../filters/schemas";
import { ManifestText } from "../plugins/manifest-text";
import {
	AuthoredEntitySchemaReference,
	EntitySchemaReference,
	SavedViewReference,
} from "../plugins/references";
import {
	PluginRyotQLDocument,
	RyotQLDocument as AuthoredRyotQLDocument,
	type ScalarExpression,
} from "../ryotql/authored";
import { OutputFieldKey } from "../ryotql/language";

const SavedViewBadRequestReason = Schema.Union([
	Schema.Struct({ code: Schema.Literal("asset-forbidden") }),
	Schema.Struct({ code: Schema.Literal("duplicate-name") }),
	Schema.Struct({ code: Schema.Literal("renderer-not-found") }),
	Schema.Struct({ code: Schema.Literal("renderer-kind-unavailable") }),
	Schema.Struct({ installationId: Schema.String, code: Schema.Literal("plugin-not-found") }),
	Schema.Struct({ code: Schema.Literal("settings-incompatible") }),
	Schema.Struct({ reference: SavedViewReference, code: Schema.Literal("builtin-view-immutable") }),
	Schema.Struct({
		code: Schema.Literal("required-field"),
		field: Schema.Literals(["name", "slug"]),
	}),
	Schema.Struct({
		code: Schema.Literal("invalid-reorder"),
		references: Schema.Array(SavedViewReference),
		issue: Schema.Literals(["empty", "duplicate", "unknown-view"]),
	}),
]);

const SavedViewNotFoundReason = Schema.Union([
	Schema.Struct({ reference: SavedViewReference, code: Schema.Literal("saved-view-not-found") }),
]);

export class SavedViewNotFound extends Schema.TaggedError<
	SavedViewNotFound,
	{ readonly brand: unique symbol }
>()("SavedViewNotFound", { reason: SavedViewNotFoundReason }) {}

export class SavedViewBadRequest extends Schema.TaggedError<
	SavedViewBadRequest,
	{ readonly brand: unique symbol }
>()("SavedViewBadRequest", { reason: SavedViewBadRequestReason }) {}

export const SavedViewDisplayKind = Schema.Literals([
	"text",
	"date",
	"json",
	"number",
	"year",
	"rating",
	"boolean",
	"managed-asset",
]);
export type SavedViewDisplayKind = typeof SavedViewDisplayKind.Type;

export const SavedViewDisplayValue = Schema.Union([
	strictStruct({ value: JsonValue, displayKind: Schema.Literal("json") }),
	strictStruct({
		displayKind: Schema.Literal("text"),
		value: Schema.NullOr(Schema.Union([DisplayText, Schema.Array(DisplayText)])),
	}),
	strictStruct({ value: Schema.NullOr(Schema.String), displayKind: Schema.Literal("date") }),
	strictStruct({ value: Schema.NullOr(Schema.Finite), displayKind: Schema.Literal("number") }),
	strictStruct({ value: Schema.NullOr(Schema.Finite), displayKind: Schema.Literal("year") }),
	strictStruct({ value: Schema.NullOr(Schema.Finite), displayKind: Schema.Literal("rating") }),
	strictStruct({ value: Schema.NullOr(Schema.Boolean), displayKind: Schema.Literal("boolean") }),
	strictStruct({
		value: Schema.NullOr(AssetLocator),
		displayKind: Schema.Literal("managed-asset"),
	}),
]);
export type SavedViewDisplayValue = typeof SavedViewDisplayValue.Type;

/** Multi-valued text cells hold one display text per value, joined in the viewer's locale. */
export const isDisplayTextList = (
	value: DisplayText | readonly DisplayText[],
): value is readonly DisplayText[] => Array.isArray(value);

const savedViewTableColumn = <Text extends Schema.Top>(label: Text) =>
	strictStruct({ label, field: OutputFieldKey, displayKind: SavedViewDisplayKind });

export const SavedViewTableColumn = savedViewTableColumn(DisplayText);
export type SavedViewTableColumn = typeof SavedViewTableColumn.Type;

/** Plugin-authored column labels are manifest text from the plugin's catalog. */
export const AuthoredSavedViewTableColumn = savedViewTableColumn(ManifestText);
export type AuthoredSavedViewTableColumn = typeof AuthoredSavedViewTableColumn.Type;
export type AuthoredSavedViewExpressionColumn = AuthoredSavedViewTableColumn & {
	readonly expression: ScalarExpression;
};

export const KernelSavedViewRendererName = Schema.Literals([
	"analytics",
	"calendar",
	"collection-browser",
	"entity-browser",
	"results-table",
]);
export type KernelSavedViewRendererName = typeof KernelSavedViewRendererName.Type;

export const CALENDAR_KERNEL_RENDERER_DISPLAY_NAME = "Calendar";
export const ANALYTICS_KERNEL_RENDERER_DISPLAY_NAME = "Analytics";

const PageSavedViewRenderer = strictStruct({
	kind: Schema.Literal("page"),
	pageId: Schema.NonEmptyString,
});

export const SavedViewRenderer = Schema.Union([
	PageSavedViewRenderer,
	strictStruct({ kind: Schema.Literal("kernel"), name: KernelSavedViewRendererName }),
	strictStruct({
		pluginId: Schema.String,
		exportName: Schema.String,
		kind: Schema.Literal("plugin"),
	}),
]);
export type SavedViewRenderer = typeof SavedViewRenderer.Type;

export const EntityBrowserLayout = Schema.Literals(["grid", "list", "table"]);
export type EntityBrowserLayout = typeof EntityBrowserLayout.Type;

const EntityBrowserProviderSearchAddAction = strictStruct({
	schema: EntitySchemaReference,
	library: ProviderLibraryMembership,
	type: Schema.Literal("provider-search"),
});

const AuthoredEntityBrowserProviderSearchAddAction = strictStruct({
	schema: AuthoredEntitySchemaReference,
	type: Schema.Literal("provider-search"),
	library: AuthoredProviderLibraryMembership,
});

export const EntityBrowserPluginRouteAddAction = strictStruct({
	packageId: PluginPackageId,
	type: Schema.Literal("plugin-route"),
	search: Schema.Record(Schema.String, Schema.String),
	path: Schema.NonEmptyString.pipe(
		Schema.check(
			Schema.makeFilter(
				(value) =>
					value.startsWith("/") &&
					!value.startsWith("//") &&
					!value.includes("?") &&
					!value.includes("#"),
			),
		),
	),
});

export const EntityBrowserAddAction = Schema.Union([
	EntityBrowserProviderSearchAddAction,
	EntityBrowserPluginRouteAddAction,
]);
export type EntityBrowserAddAction = typeof EntityBrowserAddAction.Type;

export const AuthoredEntityBrowserAddAction = Schema.Union([
	AuthoredEntityBrowserProviderSearchAddAction,
	EntityBrowserPluginRouteAddAction,
]);
export type AuthoredEntityBrowserAddAction = typeof AuthoredEntityBrowserAddAction.Type;

export const mapEntityBrowserAddActionSchema = <Schema, Mapped, Library>(
	action:
		| null
		| typeof EntityBrowserPluginRouteAddAction.Type
		| { readonly schema: Schema; readonly library: Library; readonly type: "provider-search" },
	mapSchema: (schema: Schema) => Mapped,
) =>
	action === null || action.type === "plugin-route"
		? action
		: { ...action, schema: mapSchema(action.schema) };

const SavedViewPageSize = Schema.Int.pipe(
	Schema.check(Schema.isGreaterThan(0)),
	Schema.check(Schema.isLessThanOrEqualTo(100)),
);

export const SavedViewSubject = strictStruct({
	entityAlias: Schema.NonEmptyString,
	schemas: Schema.NonEmptyArray(EntitySchemaReference),
});
export type SavedViewSubject = typeof SavedViewSubject.Type;

export const AuthoredSavedViewSubject = strictStruct({
	entityAlias: Schema.NonEmptyString,
	schemas: Schema.NonEmptyArray(AuthoredEntitySchemaReference),
});
export type AuthoredSavedViewSubject = typeof AuthoredSavedViewSubject.Type;

export const EntityBrowserSummary = strictStruct({
	image: Schema.NullOr(OutputFieldKey),
	subtitle: Schema.NullOr(
		strictStruct({
			field: OutputFieldKey,
			displayKind: Schema.Literals(["text", "date", "number", "year", "boolean"]),
		}),
	),
});
export type EntityBrowserSummary = typeof EntityBrowserSummary.Type;

export const EntityBrowserSavedViewSettings = strictStruct({
	subject: SavedViewSubject,
	pageSize: SavedViewPageSize,
	summary: EntityBrowserSummary,
	sourceName: Schema.NonEmptyString,
	defaultLayout: EntityBrowserLayout,
	addAction: Schema.NullOr(EntityBrowserAddAction),
	layouts: Schema.NonEmptyArray(EntityBrowserLayout),
	tableColumns: Schema.NullOr(Schema.NonEmptyArray(SavedViewTableColumn)),
	controls: Schema.optionalKey(
		strictStruct({
			sort: Schema.optionalKey(Schema.Boolean),
			filter: Schema.optionalKey(Schema.Boolean),
			search: Schema.optionalKey(Schema.NonEmptyString),
		}),
	),
});
export type EntityBrowserSavedViewSettings = typeof EntityBrowserSavedViewSettings.Type;

export const AuthoredEntityBrowserSavedViewSettings = strictStruct({
	...EntityBrowserSavedViewSettings.fields,
	subject: AuthoredSavedViewSubject,
	addAction: Schema.NullOr(AuthoredEntityBrowserAddAction),
	tableColumns: Schema.NullOr(Schema.NonEmptyArray(AuthoredSavedViewTableColumn)),
});
export type AuthoredEntityBrowserSavedViewSettings =
	typeof AuthoredEntityBrowserSavedViewSettings.Type;

export const ResultsTableSavedViewSettings = strictStruct({
	pageSize: SavedViewPageSize,
	sourceName: Schema.NonEmptyString,
	rowKeyFields: Schema.NonEmptyArray(OutputFieldKey),
	columns: Schema.NonEmptyArray(SavedViewTableColumn),
	entityLink: Schema.NullOr(strictStruct({ entityIdField: OutputFieldKey })),
	controls: Schema.optionalKey(
		strictStruct({
			sort: Schema.optionalKey(Schema.Boolean),
			filter: Schema.optionalKey(Schema.Boolean),
			search: Schema.optionalKey(Schema.NonEmptyString),
		}),
	),
});
export type ResultsTableSavedViewSettings = typeof ResultsTableSavedViewSettings.Type;

export const AuthoredResultsTableSavedViewSettings = strictStruct({
	...ResultsTableSavedViewSettings.fields,
	columns: Schema.NonEmptyArray(AuthoredSavedViewTableColumn),
});
export type AuthoredResultsTableSavedViewSettings =
	typeof AuthoredResultsTableSavedViewSettings.Type;

export const authoredSavedViewTexts = (view: {
	readonly settings: unknown;
	readonly renderer: { readonly kind: string };
}): ReadonlyArray<{ readonly path: string; readonly text: ManifestText }> => {
	if (view.renderer.kind !== "kernel") {
		return [];
	}
	if (Schema.is(AuthoredEntityBrowserSavedViewSettings)(view.settings)) {
		const entryEvent =
			view.settings.addAction?.type === "provider-search"
				? view.settings.addAction.library.entryEvent
				: null;
		return [
			...(entryEvent === null
				? []
				: [{ text: entryEvent.label, path: "settings.addAction.library.entryEvent.label" }]),
			...(view.settings.tableColumns ?? []).map(({ field, label }) => ({
				text: label,
				path: `settings.tableColumns.${field}.label`,
			})),
		];
	}
	return Schema.is(AuthoredResultsTableSavedViewSettings)(view.settings)
		? view.settings.columns.map(({ field, label }) => ({
				text: label,
				path: `settings.columns.${field}.label`,
			}))
		: [];
};

const ListedSavedViewBase = {
	id: SavedViewId,
	name: DisplayText,
	slug: Schema.String,
	icon: Schema.String,
	sortOrder: Schema.Finite,
	isHidden: Schema.Boolean,
	reference: SavedViewReference,
	pluginInstallationId: Schema.NullOr(Schema.String),
};

export const SavedViewSelection = {
	filter: Schema.optional(Filter),
	sort: Schema.optional(Schema.NonEmptyString),
	arguments: Schema.optional(Schema.Record(Schema.String, JsonValue)),
};

const ListedSavedViewFields = {
	...SavedViewSelection,
	...ListedSavedViewBase,
	renderer: SavedViewRenderer,
	settings: Schema.Record(Schema.String, JsonValue),
	dataSources: Schema.NullOr(AuthoredRyotQLDocument),
};

export const ListedSavedView = Schema.Union([
	strictStruct({
		...ListedSavedViewFields,
		createdAt: Schema.String,
		updatedAt: Schema.String,
		isBuiltin: Schema.Literal(false),
	}),
	strictStruct({
		...ListedSavedViewFields,
		createdAt: Schema.Null,
		updatedAt: Schema.Null,
		isBuiltin: Schema.Literal(true),
	}),
]);

export type ListedSavedView = typeof ListedSavedView.Type;

export const SavedViewCommandResponse = strictStruct({ id: SavedViewId });

const EntityBrowserKernelRenderer = strictStruct({
	kind: Schema.Literal("kernel"),
	name: Schema.Literals(["collection-browser", "entity-browser"]),
});

const ResultsTableKernelRenderer = strictStruct({
	kind: Schema.Literal("kernel"),
	name: Schema.Literal("results-table"),
});

const PluginSavedViewRenderer = strictStruct({
	pluginId: Schema.String,
	exportName: Schema.String,
	kind: Schema.Literal("plugin"),
});

const AuthoredPluginSavedViewRenderer = strictStruct({
	exportName: Schema.String,
	kind: Schema.Literal("plugin"),
});

const AuthoredQueryDocument = Schema.toType(PluginRyotQLDocument);

const savedViewConfigFields = [
	{
		dataSources: AuthoredRyotQLDocument,
		renderer: EntityBrowserKernelRenderer,
		settings: EntityBrowserSavedViewSettings,
	},
	{
		dataSources: AuthoredRyotQLDocument,
		renderer: ResultsTableKernelRenderer,
		settings: ResultsTableSavedViewSettings,
	},
	{
		renderer: PluginSavedViewRenderer,
		settings: Schema.Record(Schema.String, JsonValue),
		dataSources: Schema.NullOr(AuthoredRyotQLDocument),
	},
] as const;

const authoredSavedViewConfigFields = [
	{
		dataSources: AuthoredQueryDocument,
		renderer: EntityBrowserKernelRenderer,
		settings: AuthoredEntityBrowserSavedViewSettings,
	},
	{
		dataSources: AuthoredQueryDocument,
		renderer: ResultsTableKernelRenderer,
		settings: AuthoredResultsTableSavedViewSettings,
	},
	{
		renderer: AuthoredPluginSavedViewRenderer,
		dataSources: Schema.NullOr(AuthoredQueryDocument),
		settings: Schema.Record(Schema.String, JsonValue),
	},
] as const;

const withSavedViewConfig = <
	Common extends Schema.Struct.Fields,
	Entity extends Schema.Struct.Fields,
	Table extends Schema.Struct.Fields,
	Plugin extends Schema.Struct.Fields,
>(
	common: Common,
	[entity, table, plugin]: readonly [Entity, Table, Plugin],
) =>
	Schema.Union([
		strictStruct({ ...common, ...entity }),
		strictStruct({ ...common, ...table }),
		strictStruct({ ...common, ...plugin }),
	]);

const pageSavedViewConfigFields = {
	dataSources: Schema.Null,
	renderer: PageSavedViewRenderer,
	sort: Schema.optional(Schema.Never),
	filter: Schema.optional(Schema.Never),
	settings: Schema.Record(Schema.String, Schema.Never),
	arguments: Schema.optional(Schema.Record(Schema.String, Schema.Never)),
};

export const SavedViewRendererConfig = Schema.Union([
	withSavedViewConfig(SavedViewSelection, savedViewConfigFields),
	strictStruct(pageSavedViewConfigFields),
]);
export type SavedViewRendererConfig = typeof SavedViewRendererConfig.Type;

export const AuthoredSavedViewRendererConfig = withSavedViewConfig(
	SavedViewSelection,
	authoredSavedViewConfigFields,
);
export type AuthoredSavedViewRendererConfig = typeof AuthoredSavedViewRendererConfig.Type;

export const withAuthoredSavedViewConfig = <Common extends Schema.Struct.Fields>(common: Common) =>
	withSavedViewConfig({ ...SavedViewSelection, ...common }, authoredSavedViewConfigFields);

const createCommon = {
	...SavedViewSelection,
	icon: Schema.String,
	name: Schema.String,
	workspaceInstallationId: Schema.optional(Schema.String),
};

export const CreateSavedViewBody = Schema.Union([
	withSavedViewConfig(createCommon, savedViewConfigFields),
	strictStruct({ ...createCommon, ...pageSavedViewConfigFields }),
]);

export type CreateSavedViewBody = typeof CreateSavedViewBody.Type;

const updateCommon = {
	...SavedViewSelection,
	isHidden: Schema.Boolean,
	icon: Schema.optional(Schema.String),
	name: Schema.optional(Schema.String),
	filter: Schema.optional(Schema.NullOr(Filter)),
	sort: Schema.optional(Schema.NullOr(Schema.NonEmptyString)),
	workspaceInstallationId: Schema.optional(Schema.NullOr(Schema.String)),
};

export const updateSavedViewBody = <Common extends Schema.Struct.Fields>(common: Common) =>
	Schema.Union([
		strictStruct({ ...common, ...updateCommon }),
		withSavedViewConfig({ ...common, ...updateCommon }, savedViewConfigFields),
		strictStruct({ ...common, ...updateCommon, ...pageSavedViewConfigFields }),
	]);

export const UpdateSavedViewBody = updateSavedViewBody({});

export type UpdateSavedViewBody = typeof UpdateSavedViewBody.Type;

export const ReorderSavedViewsBody = Schema.Struct({
	references: Schema.Array(SavedViewReference),
	installationId: Schema.optional(Schema.String),
});

export type ReorderSavedViewsBody = typeof ReorderSavedViewsBody.Type;

export const ReorderSavedViewsResponse = Schema.Struct({
	references: Schema.Array(SavedViewReference),
});

export type ReorderSavedViewsResponse = typeof ReorderSavedViewsResponse.Type;
