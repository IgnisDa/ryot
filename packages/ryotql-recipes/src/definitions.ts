import { SignalCatalogState } from "@ryot-io/contract/modules/automations/schemas";
import {
	PluginEntityUserStatePolicy,
	PluginSignalAudiencePolicy,
} from "@ryot-io/contract/modules/plugins/manifest";
import {
	EntitySchemaSlug,
	EventSchemaSlug,
	RelationshipSchemaSlug,
	SandboxProviderId,
	SignalSchemaSlug,
} from "@ryot-io/contract/schema/brands";
import { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { Message } from "@ryot-io/i18n/message";
import {
	and,
	ascending,
	column,
	defineRecipe,
	eq,
	literal,
	schemaOwnerJoin,
	selectedField,
	selectedInclude,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { Result, Schema } from "effect";

const entity = table("entitySchema", "entity");
const event = table("eventSchema", "event");
const provider = table("sandboxProvider", "provider");
const relationship = table("relationshipSchema", "relationship");
const signal = table("signalSchema", "signal");

export const entityDefinitionsRecipe = defineRecipe({
	map: ({ entities }) => Result.succeed(entities),
	queries: {
		entities: selectedRows(entity, {
			limit: 20,
			orderBy: [ascending(column(entity, "slug")), ascending(column(entity, "id"))],
			selection: {
				name: selectedField(column(entity, "name"), Message),
				id: selectedField(column(entity, "id"), Schema.String),
				icon: selectedField(column(entity, "icon"), Schema.String),
				slug: selectedField(column(entity, "slug"), EntitySchemaSlug),
				pluginId: selectedField(column(entity, "pluginId"), Schema.NullOr(Schema.String)),
				propertiesSchema: selectedField(column(entity, "propertiesSchema"), PropertySchema),
				userState: selectedField(
					column(entity, "userState"),
					Schema.NullOr(PluginEntityUserStatePolicy),
				),
				mergeIdentityProperties: selectedField(
					column(entity, "mergeIdentityProperties"),
					Schema.Array(Schema.String),
				),
			},
			include: {
				providers: selectedInclude(provider, {
					limit: 100,
					orderBy: [ascending(column(provider, "slug")), ascending(column(provider, "id"))],
					selection: {
						name: selectedField(column(provider, "name"), Message),
						providerId: selectedField(column(provider, "id"), SandboxProviderId),
					},
					where: and(
						eq(column(provider, "rootEntitySchemaSlug"), column(entity, "slug")),
						schemaOwnerJoin(provider, "pluginId", entity, "pluginId"),
					),
				}),
				eventSchemas: selectedInclude(event, {
					limit: 100,
					orderBy: [ascending(column(event, "slug")), ascending(column(event, "id"))],
					where: and(
						eq(column(event, "entitySchemaSlug"), column(entity, "slug")),
						schemaOwnerJoin(event, "pluginId", entity, "pluginId"),
					),
					selection: {
						name: selectedField(column(event, "name"), Message),
						slug: selectedField(column(event, "slug"), EventSchemaSlug),
						propertiesSchema: selectedField(column(event, "propertiesSchema"), PropertySchema),
					},
				}),
			},
		}),
	},
});

export const relationshipDefinitionsRecipe = defineRecipe({
	map: ({ relationships }) => Result.succeed(relationships),
	queries: {
		relationships: selectedRows(relationship, {
			limit: 20,
			orderBy: [ascending(column(relationship, "slug")), ascending(column(relationship, "id"))],
			selection: {
				name: selectedField(column(relationship, "name"), Message),
				id: selectedField(column(relationship, "id"), Schema.String),
				slug: selectedField(column(relationship, "slug"), RelationshipSchemaSlug),
				pluginId: selectedField(column(relationship, "pluginId"), Schema.NullOr(Schema.String)),
				propertiesSchema: selectedField(column(relationship, "propertiesSchema"), PropertySchema),
				sourceEntitySchemaSlug: selectedField(
					column(relationship, "sourceEntitySchemaSlug"),
					Schema.NullOr(EntitySchemaSlug),
				),
				targetEntitySchemaSlug: selectedField(
					column(relationship, "targetEntitySchemaSlug"),
					Schema.NullOr(EntitySchemaSlug),
				),
			},
		}),
	},
});

export const activeSignalSchemasRecipe = defineRecipe({
	map: ({ signals }) => Result.succeed(signals),
	queries: {
		signals: selectedRows(signal, {
			limit: 20,
			where: eq(column(signal, "catalogState"), literal("active")),
			orderBy: [ascending(column(signal, "slug")), ascending(column(signal, "id"))],
			selection: {
				name: selectedField(column(signal, "name"), Message),
				id: selectedField(column(signal, "id"), Schema.String),
				slug: selectedField(column(signal, "slug"), SignalSchemaSlug),
				catalogState: selectedField(column(signal, "catalogState"), SignalCatalogState),
				pluginId: selectedField(column(signal, "pluginId"), Schema.NullOr(Schema.String)),
				propertiesSchema: selectedField(column(signal, "propertiesSchema"), PropertySchema),
				audiencePolicy: selectedField(column(signal, "audiencePolicy"), PluginSignalAudiencePolicy),
			},
		}),
	},
});
