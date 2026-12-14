import { savedViewPath } from "@ryot-io/contract/modules/plugins/navigation";
import type {
	PluginIdentityReference,
	QueryOwnerReference,
	SavedViewReference,
} from "@ryot-io/contract/modules/plugins/references";
import type { PluginRyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import type { AuthoredEntityBrowserSavedViewSettings } from "@ryot-io/contract/modules/saved-views/schemas";
import {
	EntitySchemaSlug,
	type PluginId,
	type PluginPackageId,
} from "@ryot-io/contract/schema/brands";
import { mediaPlugin } from "@ryot-io/media-plugin";
import {
	and,
	ascending,
	castJson,
	column,
	contains,
	document,
	field,
	inArray,
	jsonPath,
	literal,
	rows,
	schemaOwnerPredicate,
	table,
} from "@ryot-io/ryotql";
import {
	savedViewRecordRecipe,
	savedViewRecordsRecipe,
	savedViewReferenceArguments,
} from "@ryot-io/ryotql-recipes/saved-view-records";
import { filter, parameters } from "@ryot-io/ryotql/authoring";
import { Effect, Schema } from "effect";

import { requirePresent } from "~/support/assertions";

import type { Client } from "./auth";
import { manifestText } from "./manifest-text";
import { executeRyotQLRecipe } from "./ryotql";

class SavedViewFixtureError extends Schema.TaggedError<
	SavedViewFixtureError,
	{ readonly brand: unique symbol }
>()("SavedViewFixtureError", { message: Schema.String }) {}

const entity = table("entity", "entity");
const properties = column(entity, "properties");
export const rowsFields = [
	field("entityId", column(entity, "id")),
	field("image", castJson(jsonPath(properties, "images", 0))),
	field("name", column(entity, "name")),
	field("year", jsonPath(properties, "publishYear")),
	field("ownerPluginId", column(entity, "entitySchemaPluginId")),
	field("entitySchemaSlug", column(entity, "entitySchemaSlug")),
];

export const buildPluginSavedViewDataSources = (
	entitySchemaSlugs: readonly [string, ...string[]],
	owner: QueryOwnerReference = { kind: "self" },
): PluginRyotQLDocument => {
	const browserParameters = parameters({
		fields: {
			search: {
				type: "string",
				label: manifestText("Search"),
				description: "Entity name contains",
			},
		},
	});
	return {
		...document({
			savedView: rows(entity, {
				limit: 2,
				fields: rowsFields,
				orderBy: [ascending(column(entity, "name")), ascending(column(entity, "id"))],
				where: and(
					filter(),
					browserParameters.whenSet(
						"search",
						contains(column(entity, "name"), browserParameters.value("search")),
					),
					inArray(
						column(entity, "entitySchemaSlug"),
						entitySchemaSlugs.map((slug) => literal(slug)),
					),
					schemaOwnerPredicate(entity, "entitySchemaPluginId", owner),
				),
			}),
		}),
		parameters: browserParameters.schema,
		controls: {
			filter: {
				alias: "entity",
				kind: "browse" as const,
				schemas: [
					{ owner, slug: entitySchemaSlugs[0] },
					...entitySchemaSlugs.slice(1).map((slug) => ({ slug, owner })),
				] as const,
			},
		},
	};
};

const mediaPluginPackage = { scope: "system", packageId: mediaPlugin.metadata.packageId } as const;

const mediaPluginOwner: PluginIdentityReference = { kind: "package", ...mediaPluginPackage };

export const pluginRowsDataSources: PluginRyotQLDocument = buildPluginSavedViewDataSources(
	["book"],
	mediaPluginOwner,
);

export const rowsDataSourceDependencies = { media: mediaPluginPackage };

export const buildAuthoredEntityBrowserSettings = (
	schemaSlug = "book",
	owner: AuthoredEntityBrowserSavedViewSettings["subject"]["schemas"][number]["owner"] = {
		kind: "self",
	},
): AuthoredEntityBrowserSavedViewSettings => ({
	pageSize: 2,
	addAction: null,
	defaultLayout: "grid",
	sourceName: "savedView",
	layouts: ["grid", "list", "table"],
	summary: { image: null, subtitle: null },
	controls: { filter: true, search: "search" },
	subject: { entityAlias: "entity", schemas: [{ owner, slug: EntitySchemaSlug.make(schemaSlug) }] },
	tableColumns: [
		{ field: "name", displayKind: "text", label: manifestText("Name") },
		{ field: "year", displayKind: "number", label: manifestText("Year") },
	],
});

export const authoredEntityBrowserSettings: AuthoredEntityBrowserSavedViewSettings =
	buildAuthoredEntityBrowserSettings("book", { kind: "self" });

export const listSavedViews = (
	client: Client,
	options: { pluginId?: PluginId; includeHidden?: boolean } = {},
) =>
	executeRyotQLRecipe(
		client,
		savedViewRecordsRecipe,
		{ pluginId: options.pluginId, includeHidden: options.includeHidden },
		{ pages: { savedViews: { limit: 100 } } },
	).pipe(Effect.map((result) => result.items));

export const savedViewRecordPath = (view: {
	readonly reference: SavedViewReference;
	readonly packageId: null | PluginPackageId;
}) =>
	view.reference.kind === "plugin"
		? savedViewPath({
				kind: "plugin",
				slug: view.reference.slug,
				packageId: requirePresent(view.packageId, "Plugin saved view has no package identity"),
			})
		: savedViewPath(view.reference);

export const findBuiltinSavedView = (client: Client, reference: SavedViewReference) =>
	Effect.gen(function* () {
		const view = yield* getSavedView(client, reference);
		return requirePresent(view.isBuiltin ? view : undefined, "Built-in saved view not found");
	});

export const getSavedView = (client: Client, reference: SavedViewReference) =>
	Effect.gen(function* () {
		const decoded = yield* executeRyotQLRecipe(
			client,
			savedViewRecordRecipe,
			savedViewReferenceArguments(reference),
		);
		if (!decoded) {
			return yield* new SavedViewFixtureError({ message: "Saved view not found" });
		}
		return decoded;
	});
