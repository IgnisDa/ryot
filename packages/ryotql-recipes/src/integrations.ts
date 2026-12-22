import {
	IntegrationProvider,
	IntegrationSnapshot,
} from "@ryot-io/contract/modules/integrations/schemas";
import { IntegrationId, IntegrationWebhookToken, PluginId } from "@ryot-io/contract/schema/brands";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	and,
	ascending,
	column,
	defineRecipe,
	descending,
	eq,
	type Recipe,
	selectedField,
	selectedOptionalRow,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { parameters } from "@ryot-io/ryotql/authoring";
import { Option, Result, Schema } from "effect";

import { IsoDateString } from "./codecs";

const integration = table("integration", "integration");
const selection = {
	id: selectedField(column(integration, "id"), IntegrationId),
	createdAt: selectedField(column(integration, "createdAt"), IsoDateString),
	updatedAt: selectedField(column(integration, "updatedAt"), IsoDateString),
	isDisabled: selectedField(column(integration, "isDisabled"), Schema.Boolean),
	provider: selectedField(column(integration, "provider"), IntegrationProvider),
	lot: selectedField(column(integration, "lot"), IntegrationSnapshot.fields.lot),
	name: selectedField(column(integration, "name"), Schema.NullOr(Schema.String)),
	pluginId: selectedField(column(integration, "pluginId"), Schema.NullOr(PluginId)),
	minimumProgress: selectedField(column(integration, "minimumProgress"), Schema.Finite),
	maximumProgress: selectedField(column(integration, "maximumProgress"), Schema.Finite),
	lastFinishedAt: selectedField(
		column(integration, "lastFinishedAt"),
		Schema.NullOr(IsoDateString),
	),
	extraSettings: selectedField(
		column(integration, "extraSettings"),
		IntegrationSnapshot.fields.extraSettings,
	),
};

export const integrationsRecipe = (() => {
	const recipeParameters = parameters({
		fields: {
			provider: {
				type: "string",
				description: "Query provider",
				label: kernelMessage("recipe.parameter.provider"),
			},
			isDisabled: {
				type: "boolean",
				description: "Query isDisabled",
				label: kernelMessage("recipe.parameter.disabled"),
			},
		},
	});

	const predicates = [
		recipeParameters.whenSet(
			"provider",
			eq(column(integration, "provider"), recipeParameters.value("provider")),
		),
		recipeParameters.whenSet(
			"isDisabled",
			eq(column(integration, "isDisabled"), recipeParameters.value("isDisabled")),
		),
	];
	return defineRecipe({
		parameters: recipeParameters.schema,
		map: ({ integrations }) => Result.succeed(integrations),
		queries: {
			integrations: selectedRows(integration, {
				selection,

				limit: 20,
				where: predicates.length > 0 ? and(...predicates) : undefined,
				orderBy: [
					descending(column(integration, "createdAt")),
					descending(column(integration, "id")),
				],
			}),
		},
	});
})();

export const integrationRecipe = (() => {
	const recipeParameters = parameters({
		fields: {
			id: {
				type: "string",
				description: "Query argument",
				validation: { required: true },
				label: kernelMessage("recipe.parameter.id"),
			},
		},
	});
	return defineRecipe({
		parameters: recipeParameters.schema,
		map: ({ integration: item }) =>
			Result.succeed(item === undefined ? Option.none() : Option.some(item)),
		queries: {
			integration: selectedOptionalRow(integration, {
				orderBy: [ascending(column(integration, "id"))],
				where: eq(column(integration, "id"), recipeParameters.value("id")),
				selection: {
					...selection,
					excludedSites: selectedField(
						column(integration, "excludedSites"),
						Schema.Array(Schema.String),
					),
					webhookToken: selectedField(
						column(integration, "webhookToken"),
						Schema.NullOr(IntegrationWebhookToken),
					),
					providerSpecifics: selectedField(
						column(integration, "providerSpecifics"),
						IntegrationSnapshot.fields.providerSpecifics,
					),
				},
			}),
		},
	});
})();

export type IntegrationSummary = IntegrationList["items"][number];
export type IntegrationList = Recipe.Success<typeof integrationsRecipe>;
export type IntegrationDetail = Recipe.Success<typeof integrationRecipe>;
