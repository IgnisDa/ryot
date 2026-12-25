import { SavedViewReference } from "@ryot-io/contract/modules/plugins/references";
import type { ScalarExpression } from "@ryot-io/contract/modules/ryotql/authored";
import { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { SavedViewRenderer } from "@ryot-io/contract/modules/saved-views/schemas";
import { PluginPackageId, SavedViewId } from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { DisplayText } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	and,
	ascending,
	castText,
	column,
	conditional,
	defineRecipe,
	eq,
	isNotNull,
	jsonPath,
	literal,
	or,
	type Recipe,
	selectedField,
	selectedOptionalRow,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { parameters } from "@ryot-io/ryotql/authoring";
import { Result, Schema } from "effect";

import { IsoDateString } from "./codecs";

const savedView = table("savedView", "savedView");
const selection = {
	id: selectedField(column(savedView, "id"), SavedViewId),
	name: selectedField(column(savedView, "name"), DisplayText),
	slug: selectedField(column(savedView, "slug"), Schema.String),
	icon: selectedField(column(savedView, "icon"), Schema.String),
	isHidden: selectedField(column(savedView, "isHidden"), Schema.Boolean),
	sortOrder: selectedField(column(savedView, "sortOrder"), Schema.Finite),
	isBuiltin: selectedField(column(savedView, "isBuiltin"), Schema.Boolean),
	renderer: selectedField(column(savedView, "renderer"), SavedViewRenderer),
	reference: selectedField(column(savedView, "reference"), SavedViewReference),
	createdAt: selectedField(column(savedView, "createdAt"), Schema.NullOr(IsoDateString)),
	updatedAt: selectedField(column(savedView, "updatedAt"), Schema.NullOr(IsoDateString)),
	packageId: selectedField(column(savedView, "packageId"), Schema.NullOr(PluginPackageId)),
	dataSources: selectedField(column(savedView, "dataSources"), Schema.NullOr(RyotQLDocument)),
	settings: selectedField(column(savedView, "settings"), Schema.Record(Schema.String, JsonValue)),
};

export const savedViewRecordsRecipe = (() => {
	const recipeParameters = parameters({
		fields: {
			pluginId: {
				type: "string",
				description: "Query pluginId",
				label: kernelMessage("recipe.parameter.plugin"),
			},
			includeHidden: {
				type: "boolean",
				defaultValue: false,
				description: "Query includeHidden",
				label: kernelMessage("recipe.parameter.include-hidden"),
			},
		},
	});

	const predicates = [
		or(
			eq(recipeParameters.value("includeHidden"), literal(true)),
			eq(column(savedView, "isHidden"), literal(false)),
		),
		recipeParameters.whenSet(
			"pluginId",
			eq(column(savedView, "pluginId"), recipeParameters.value("pluginId")),
		),
	];
	return defineRecipe({
		parameters: recipeParameters.schema,
		map: ({ savedViews }) => Result.succeed(savedViews),
		queries: {
			savedViews: selectedRows(savedView, {
				selection,

				limit: 20,
				where: predicates.length > 0 ? and(...predicates) : undefined,
				orderBy: [
					ascending(column(savedView, "packageId")),
					ascending(column(savedView, "sortOrder")),
					ascending(column(savedView, "slug")),
				],
			}),
		},
	});
})();

const librarySearchQuery = (name: "librarySearch" | "librarySimilar") =>
	isNotNull(jsonPath(column(savedView, "dataSources"), "queries", name));

/** The views whose entity browser search can use, hidden ones included. */
export const librarySearchViewsRecipe = defineRecipe({
	map: ({ savedViews }) => Result.succeed(savedViews),
	queries: {
		savedViews: selectedRows(savedView, {
			limit: 100,
			orderBy: [
				ascending(column(savedView, "packageId")),
				ascending(column(savedView, "sortOrder")),
				ascending(column(savedView, "slug")),
			],
			where: and(
				eq(castText(jsonPath(column(savedView, "renderer"), "kind")), literal("kernel")),
				eq(castText(jsonPath(column(savedView, "renderer"), "name")), literal("entity-browser")),
				librarySearchQuery("librarySearch"),
			),
			selection: {
				id: selection.id,
				name: selection.name,
				icon: selection.icon,
				settings: selection.settings,
				reference: selection.reference,
				packageId: selection.packageId,
				findsSimilar: selectedField(
					conditional(librarySearchQuery("librarySimilar"), literal(true), literal(false)),
					Schema.Boolean,
				),
			},
		}),
	},
});

export type LibrarySearchViewRecord = Recipe.Success<
	typeof librarySearchViewsRecipe
>["items"][number];

const savedViewReferenceFields = {
	slug: {
		type: "string",
		defaultValue: "",
		description: "Builtin saved view slug",
		label: kernelMessage("recipe.parameter.slug"),
	},
	pluginId: {
		type: "string",
		defaultValue: "",
		description: "Local saved view plugin ID",
		label: kernelMessage("recipe.parameter.plugin"),
	},
	referenceKind: {
		type: "enum",
		defaultValue: "kernel",
		description: "Saved view reference kind",
		label: kernelMessage("recipe.parameter.reference-kind"),
		choices: { kind: "static", values: [{ value: "kernel" }, { value: "plugin" }] },
	},
} as const;

const savedViewReferencePredicate = (
	reference: ScalarExpression,
	input: {
		readonly kind: ScalarExpression;
		readonly slug: ScalarExpression;
		readonly pluginId: ScalarExpression;
	},
) =>
	and(
		eq(castText(jsonPath(reference, "kind")), input.kind),
		or(
			and(eq(input.kind, literal("kernel")), eq(castText(jsonPath(reference, "slug")), input.slug)),
			and(
				eq(input.kind, literal("plugin")),
				eq(castText(jsonPath(reference, "pluginId")), input.pluginId),
				eq(castText(jsonPath(reference, "slug")), input.slug),
			),
		),
	);
const referenceParameters = parameters({ fields: savedViewReferenceFields });
export const savedViewRecordRecipe = defineRecipe({
	parameters: referenceParameters.schema,
	map: ({ savedView: record }) => Result.succeed(record),
	queries: {
		savedView: selectedOptionalRow(savedView, {
			selection,
			orderBy: [ascending(column(savedView, "id"))],
			where: savedViewReferencePredicate(column(savedView, "reference"), {
				slug: referenceParameters.value("slug"),
				pluginId: referenceParameters.value("pluginId"),
				kind: referenceParameters.value("referenceKind"),
			}),
		}),
	},
});

const pluginSavedViewParameters = parameters({
	fields: {
		slug: {
			type: "string",
			validation: { required: true },
			description: "Plugin saved view slug",
			label: kernelMessage("recipe.parameter.slug"),
		},
		packageId: {
			type: "string",
			validation: { required: true },
			description: "Plugin package ID",
			label: kernelMessage("recipe.parameter.plugin"),
		},
	},
});

export const pluginSavedViewReferenceRecipe = defineRecipe({
	parameters: pluginSavedViewParameters.schema,
	map: ({ savedView: record }) => Result.succeed(record?.reference ?? null),
	queries: {
		savedView: selectedOptionalRow(savedView, {
			orderBy: [ascending(column(savedView, "id"))],
			selection: { reference: selectedField(column(savedView, "reference"), SavedViewReference) },
			where: and(
				eq(column(savedView, "packageId"), pluginSavedViewParameters.value("packageId")),
				eq(column(savedView, "slug"), pluginSavedViewParameters.value("slug")),
			),
		}),
	},
});

export type SavedViewRecord = NonNullable<Recipe.Success<typeof savedViewRecordRecipe>>;
