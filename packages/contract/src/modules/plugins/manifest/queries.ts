import { Schema } from "effect";

import { Entitlement } from "../../../schema/entitlement";
import { JsonValue } from "../../../schema/json";
import { strictStruct } from "../../../schema/utils";
import { Filter } from "../../filters/schemas";
import { ListLayout, PublishedMark, PublishedUnit } from "../../publishing/schemas";
import { PluginRyotQLDocument } from "../../ryotql/authored";
import { OutputFieldKey } from "../../ryotql/language";
import { PluginParameterSchema } from "../../ryotql/parameters";
import {
	AuthoredCountText,
	AuthoredRowText,
	RowSourcePrecision,
	RowSourceQuery,
} from "../../ryotql/row-source";
import { AuthoredSavedViewSubject, withAuthoredSavedViewConfig } from "../../saved-views/schemas";
import { ManifestText } from "../manifest-text";
import { pluginManifestSlug } from "./primitives";
import { PluginOperationJsonSchema } from "./scripts";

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
	/** Related items in order, such as the steps of a recipe, offered with the item they belong to. */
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

export const PluginDocumentQuery = strictStruct({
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
	scriptSlug: pluginManifestSlug,
	parameters: PluginParameterSchema,
	result: Schema.Record(Schema.NonEmptyString, PluginOperationJsonSchema),
});

export type PluginScriptQuery = Schema.Schema.Type<typeof PluginScriptQuery>;

export const PluginQuery = Schema.Union([PluginDocumentQuery, PluginScriptQuery]);
