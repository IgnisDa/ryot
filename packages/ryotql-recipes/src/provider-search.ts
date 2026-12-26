import { EntityArtworkShape } from "@ryot-io/contract/modules/plugins/manifest/entity-schemas";
import {
	type EntitySchemaReference,
	ownerIdentityReference,
} from "@ryot-io/contract/modules/plugins/references";
import { EntitySchemaSlug, SandboxProviderId } from "@ryot-io/contract/schema/brands";
import { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { Message } from "@ryot-io/i18n/message";
import type { Recipe } from "@ryot-io/ryotql";
import {
	and,
	ascending,
	column,
	defineRecipe,
	eq,
	join,
	literal,
	schemaOwnerPredicate,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { Result, Schema } from "effect";

export const providerSearchRecipe = (input: { readonly schema: EntitySchemaReference }) => {
	const provider = table("sandboxProvider", "provider");
	const operation = table("sandboxProviderOperation", "operation");
	const plugin = table("plugin", "plugin");
	const entitySchema = table("entitySchema", "entitySchema");

	return defineRecipe({
		map: ({ providers }) => Result.succeed(providers),
		queries: {
			providers: selectedRows(provider, {
				limit: 100,
				orderBy: [ascending(column(provider, "slug")), ascending(column(provider, "id"))],
				where: and(
					eq(column(provider, "rootEntitySchemaSlug"), literal(input.schema.slug)),
					schemaOwnerPredicate(provider, "pluginId", ownerIdentityReference(input.schema.owner)),
					eq(column(operation, "operation"), literal("search")),
					eq(column(plugin, "status"), literal("active")),
				),
				joins: [
					join("inner", operation, eq(column(provider, "id"), column(operation, "providerId"))),
					join("inner", plugin, eq(column(provider, "pluginId"), column(plugin, "id"))),
					join(
						"inner",
						entitySchema,
						and(
							eq(column(entitySchema, "slug"), literal(input.schema.slug)),
							schemaOwnerPredicate(
								entitySchema,
								"pluginId",
								ownerIdentityReference(input.schema.owner),
							),
						),
					),
				],
				selection: {
					providerName: selectedField(column(provider, "name"), Message),
					providerId: selectedField(column(provider, "id"), SandboxProviderId),
					providerSlug: selectedField(column(provider, "slug"), Schema.String),
					rootEntitySchemaSlug: selectedField(
						column(provider, "rootEntitySchemaSlug"),
						EntitySchemaSlug,
					),
					artworkShape: selectedField(
						column(entitySchema, "artworkShape"),
						Schema.NullOr(EntityArtworkShape),
					),
					searchOptionsSchema: selectedField(
						column(operation, "optionsSchema"),
						Schema.NullOr(PropertySchema),
					),
				},
			}),
		},
	});
};

export type ProviderSearchResult = Recipe.Success<ReturnType<typeof providerSearchRecipe>>;
