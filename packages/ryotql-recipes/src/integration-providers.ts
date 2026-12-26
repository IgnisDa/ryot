import { integrationCommonSchema } from "@ryot-io/contract/modules/integrations/schemas";
import { integrationLots } from "@ryot-io/contract/modules/integrations/types";
import { SourcePlan } from "@ryot-io/contract/modules/plugins/execution";
import {
	evaluateIngestionReadiness,
	IngestionReadinessMetadata,
} from "@ryot-io/contract/modules/plugins/ingestion-readiness";
import { PluginBrowserSource } from "@ryot-io/contract/modules/plugins/manifest/integrations";
import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { Entitlement } from "@ryot-io/contract/schema/entitlement";
import { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { Message } from "@ryot-io/i18n/message";
import {
	ascending,
	column,
	defineRecipe,
	type Recipe,
	selectedField,
	type SelectedRow,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { Result, Schema } from "effect";

const provider = table("integrationProvider", "provider");

const readinessConnections = Schema.Array(
	Schema.Struct({
		id: Schema.String,
		field: Schema.String,
		provider: Schema.String,
		integrationId: Schema.NullOr(Schema.String),
	}),
);

const providerSelection = {
	name: selectedField(column(provider, "name"), Message),
	id: selectedField(column(provider, "id"), Schema.String),
	slug: selectedField(column(provider, "slug"), Schema.String),
	description: selectedField(column(provider, "description"), Message),
	hasScript: selectedField(column(provider, "hasScript"), Schema.Boolean),
	plan: selectedField(column(provider, "plan"), Schema.NullOr(SourcePlan)),
	pluginId: selectedField(column(provider, "pluginId"), Schema.NullOr(PluginId)),
	settingsSchema: selectedField(column(provider, "settingsSchema"), PropertySchema),
	lot: selectedField(column(provider, "lot"), Schema.Literals([...integrationLots])),
	browser: selectedField(column(provider, "browser"), Schema.NullOr(PluginBrowserSource)),
	entitlement: selectedField(column(provider, "entitlement"), Schema.NullOr(Entitlement)),
	packageId: selectedField(column(provider, "packageId"), Schema.NullOr(PluginPackageId)),
	scriptSlug: selectedField(column(provider, "scriptSlug"), Schema.NullOr(Schema.String)),
	installationId: selectedField(column(provider, "installationId"), Schema.NullOr(Schema.String)),
	readinessConnections: selectedField(
		column(provider, "readinessConnections"),
		readinessConnections,
	),
	pluginScope: selectedField(
		column(provider, "pluginScope"),
		Schema.NullOr(Schema.Literals(["system", "user"])),
	),
	readinessMetadata: selectedField(
		column(provider, "readinessMetadata"),
		Schema.NullOr(IngestionReadinessMetadata),
	),
};

export const evaluateIntegrationProviderReadiness = (
	item: Pick<
		SelectedRow<typeof providerSelection>,
		| "plan"
		| "hasScript"
		| "scriptSlug"
		| "settingsSchema"
		| "readinessMetadata"
		| "readinessConnections"
	>,
	settings?: Readonly<Record<string, unknown>>,
	integrationId?: string,
) =>
	item.readinessMetadata === null || item.scriptSlug === null || !item.hasScript
		? { plan: null, blockReasons: [], ready: item.hasScript }
		: evaluateIngestionReadiness({
				settings,
				kind: "script",
				operation: item.scriptSlug,
				metadata: item.readinessMetadata,
				sourcePlan: item.plan ?? undefined,
				settingsSchema: item.settingsSchema,
				connectedFields: item.readinessConnections
					.filter((connection) => {
						const property = item.settingsSchema.fields[connection.field];
						return (
							settings !== undefined &&
							settings[connection.field] === connection.id &&
							connection.integrationId === (integrationId ?? null) &&
							property?.type === "string" &&
							property.format?.kind === "oauth-connection" &&
							property.format.provider === connection.provider
						);
					})
					.map(({ field }) => field),
			});

export const integrationProvidersRecipe = defineRecipe({
	queries: {
		providers: selectedRows(provider, {
			limit: 20,
			selection: providerSelection,
			orderBy: [ascending(column(provider, "slug")), ascending(column(provider, "id"))],
		}),
	},
	map: ({ providers }) =>
		Result.try(() => ({
			...providers,
			items: providers.items.map((item) => ({
				reference: { slug: item.slug, owner: definitionOwner(item.pluginId) },
				...item,
				readiness: evaluateIntegrationProviderReadiness(item),
				commonSchema: integrationCommonSchema(
					item.lot,
					item.pluginId !== null && item.browser?.observe.kind !== "activity",
				),
			})),
		})),
});

export type IntegrationProvidersPage = Recipe.Success<typeof integrationProvidersRecipe>;
