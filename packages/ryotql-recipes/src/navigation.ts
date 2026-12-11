import { SavedViewReference } from "@ryot-io/contract/modules/plugins/references";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { DisplayText } from "@ryot-io/i18n/message";
import {
	ascending,
	column,
	defineRecipe,
	entitySchemaPredicate,
	type Recipe,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { Schema } from "effect";

const collection = table("entity", "collection");
const savedView = table("savedView", "savedView");

export const navigationRecipe = defineRecipe({
	queries: {
		collections: selectedRows(collection, {
			limit: 100,
			orderBy: [ascending(column(collection, "name"))],
			where: entitySchemaPredicate(collection, "collection", { kind: "kernel" }),
			selection: {
				id: selectedField(column(collection, "id"), Schema.String),
				name: selectedField(column(collection, "name"), Schema.String),
			},
		}),
		savedViews: selectedRows(savedView, {
			limit: 100,
			orderBy: [
				ascending(column(savedView, "packageId")),
				ascending(column(savedView, "sortOrder")),
				ascending(column(savedView, "slug")),
			],
			selection: {
				name: selectedField(column(savedView, "name"), DisplayText),
				slug: selectedField(column(savedView, "slug"), Schema.String),
				icon: selectedField(column(savedView, "icon"), Schema.String),
				isHidden: selectedField(column(savedView, "isHidden"), Schema.Boolean),
				sortOrder: selectedField(column(savedView, "sortOrder"), Schema.Finite),
				reference: selectedField(column(savedView, "reference"), SavedViewReference),
				packageId: selectedField(column(savedView, "packageId"), Schema.NullOr(PluginPackageId)),
				pluginInstallationId: selectedField(
					column(savedView, "pluginInstallationId"),
					Schema.NullOr(Schema.String),
				),
			},
		}),
	},
});

type NavigationPages = Recipe.Success<typeof navigationRecipe>;

export const navigationData = (
	savedViews: NavigationPages["savedViews"]["items"],
	collections: NavigationPages["collections"]["items"],
) => ({
	savedViews,
	collections: collections.map((item, index) => ({
		slug: item.id,
		reference: null,
		name: item.name,
		isHidden: false,
		packageId: null,
		sortOrder: index,
		icon: "layers-3",
		pluginInstallationId: null,
	})),
});

export type NavigationData = ReturnType<typeof navigationData>;
export type NavigationView = NavigationData["savedViews"][number];
