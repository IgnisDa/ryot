import { DisplayText } from "@ryot-io/i18n/message";
import { Array as Arr, Schema } from "effect";

import { SavedViewId } from "../../schema/brands";
import { JsonValue } from "../../schema/json";
import { strictStruct } from "../../schema/utils";
import { AssetLocator } from "../assets/schemas";
import { Filter, filterChoice } from "../filters/schemas";
import { ManifestText } from "../plugins/manifest-text";
import {
	DeclaredEntitySchemaReference,
	ResolvedEntitySchemaReference,
	SavedViewReference,
} from "../plugins/references";
import {
	PluginRyotQLDocument,
	RyotQLDocument as AuthoredRyotQLDocument,
	type ScalarExpression,
} from "../ryotql/authored";
import { OutputFieldKey } from "../ryotql/language";

export const SavedViewDisplayKind = Schema.Literals([
	"text",
	"date",
	"json",
	"number",
	"duration",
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
	/** Whole or part minutes. */
	strictStruct({ value: Schema.NullOr(Schema.Finite), displayKind: Schema.Literal("duration") }),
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

const savedViewTableColumn = <Text extends Schema.Top>(text: Text) =>
	strictStruct({
		label: text,
		field: OutputFieldKey,
		displayKind: SavedViewDisplayKind,
		/** The view's sort choice this column's header applies. */
		sort: Schema.optionalKey(Schema.NonEmptyString),
		/** Names for the values of a text column that holds one of a fixed set. */
		choices: Schema.optionalKey(Schema.NonEmptyArray(filterChoice(text))),
	});

type AuthoredColumnTexts = { readonly field: string } & Pick<
	AuthoredSavedViewTableColumn,
	"label" | "choices"
>;

const authoredColumnTexts = (path: string, columns: readonly AuthoredColumnTexts[]) =>
	columns.flatMap(({ field, label, choices }) => [
		{ text: label, path: `${path}.${field}.label` },
		...(choices ?? []).map((choice) => ({
			text: choice.label,
			path: `${path}.${field}.choices.${choice.value}.label`,
		})),
	]);

/** A column's labels as `text` renders them. */
export const mapColumnTexts = (
	column: AuthoredSavedViewTableColumn,
	text: (value: ManifestText) => DisplayText,
): SavedViewTableColumn => {
	const { choices, ...rest } = column;
	return {
		...rest,
		label: text(column.label),
		...(choices === undefined
			? {}
			: { choices: Arr.map(choices, ({ value, label }) => ({ value, label: text(label) })) }),
	};
};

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

export const SavedViewRenderer = Schema.Union([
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

const SavedViewPageSize = Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0)));

export const SavedViewSubject = strictStruct({
	entityAlias: Schema.NonEmptyString,
	schemas: Schema.NonEmptyArray(ResolvedEntitySchemaReference),
});
export type SavedViewSubject = typeof SavedViewSubject.Type;

export const AuthoredSavedViewSubject = strictStruct({
	entityAlias: Schema.NonEmptyString,
	schemas: Schema.NonEmptyArray(DeclaredEntitySchemaReference),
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
		return authoredColumnTexts("settings.tableColumns", view.settings.tableColumns ?? []);
	}
	return Schema.is(AuthoredResultsTableSavedViewSettings)(view.settings)
		? authoredColumnTexts("settings.columns", view.settings.columns)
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

export const ListedSavedView = strictStruct({
	...ListedSavedViewFields,
	createdAt: Schema.Null,
	updatedAt: Schema.Null,
	isBuiltin: Schema.Literal(true),
});

export type ListedSavedView = typeof ListedSavedView.Type;

const EntityBrowserKernelRenderer = strictStruct({
	kind: Schema.Literal("kernel"),
	name: Schema.Literals(["collection-browser", "entity-browser"]),
});

const ResultsTableKernelRenderer = strictStruct({
	kind: Schema.Literal("kernel"),
	name: Schema.Literal("results-table"),
});

const AuthoredPluginSavedViewRenderer = strictStruct({
	exportName: Schema.String,
	kind: Schema.Literal("plugin"),
});

const AuthoredQueryDocument = Schema.toType(PluginRyotQLDocument);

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

export const withAuthoredSavedViewConfig = <Common extends Schema.Struct.Fields>(common: Common) =>
	Schema.Union([
		strictStruct({ ...SavedViewSelection, ...common, ...authoredSavedViewConfigFields[0] }),
		strictStruct({ ...SavedViewSelection, ...common, ...authoredSavedViewConfigFields[1] }),
		strictStruct({ ...SavedViewSelection, ...common, ...authoredSavedViewConfigFields[2] }),
	]);
