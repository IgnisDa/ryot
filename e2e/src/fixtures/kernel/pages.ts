import type { ContractRequest } from "@ryot-io/contract/client";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type { AuthoredEntityBrowserSavedViewSettings } from "@ryot-io/contract/modules/saved-views/schemas";
import { EntitySchemaSlug } from "@ryot-io/contract/schema/brands";
import {
	and,
	ascending,
	column,
	contains,
	document,
	field,
	inArray,
	literal,
	rows,
	table,
} from "@ryot-io/ryotql";
import { parameters } from "@ryot-io/ryotql/authoring";

import type { Client } from "./auth";
import { manifestText } from "./manifest-text";

type PrepareClientPageRequest = ContractRequest<"pages", "prepare">;
type CheckClientPageFreshnessRequest = ContractRequest<"pages", "checkFreshness">;
type AuthoredSubjectSchemas = AuthoredEntityBrowserSavedViewSettings["subject"]["schemas"];
type SavedViewClientPageTarget = Extract<
	PrepareClientPageRequest["payload"]["target"],
	{ kind: "saved-view" }
>;
type PluginEntityBrowserSavedView = Extract<
	PluginManifest["savedViews"][number],
	{ renderer: { name: "entity-browser" | "collection-browser" } }
>;

export const prepareClientPage = (
	client: Client,
	reference: SavedViewClientPageTarget["reference"],
) =>
	client.call((contract) =>
		contract.pages.prepare({ payload: { target: { reference, kind: "saved-view" } } }),
	);

export const checkClientPageFreshness = (
	client: Client,
	identity: CheckClientPageFreshnessRequest["payload"]["identity"],
) => client.call((contract) => contract.pages.checkFreshness({ payload: { identity } }));

const defaultAuthoredSubjectSchemas: AuthoredSubjectSchemas = [
	{ owner: { kind: "kernel" }, slug: EntitySchemaSlug.make("collection") },
];

export const buildPluginEntityBrowserSavedView = (input: {
	readonly slug: string;
	readonly name: string;
	readonly icon?: string;
	readonly sortOrder?: number;
	readonly entityIds?: readonly string[];
	readonly schemas?: AuthoredSubjectSchemas;
	readonly dataSources?: PluginEntityBrowserSavedView["dataSources"];
	readonly settings?: Partial<AuthoredEntityBrowserSavedViewSettings>;
}): PluginEntityBrowserSavedView => {
	const entity = table("entity", "browserEntity");
	const inputs = parameters({
		fields: {
			search: {
				type: "string",
				label: manifestText("Search"),
				description: "Entity name contains",
			},
		},
	});
	const entityIds = input.entityIds ?? [];
	const searchPredicate = inputs.whenSet(
		"search",
		contains(column(entity, "name"), inputs.value("search")),
	);
	const where =
		entityIds.length > 0
			? and(
					inArray(
						column(entity, "id"),
						entityIds.map((id) => literal(id)),
					),
					searchPredicate,
				)
			: searchPredicate;
	return {
		slug: input.slug,
		icon: input.icon ?? "library",
		name: manifestText(input.name),
		sortOrder: input.sortOrder ?? 0,
		renderer: { kind: "kernel", name: "entity-browser" },
		settings: {
			pageSize: 2,
			tableColumns: null,
			defaultLayout: "grid",
			sourceName: "entities",
			layouts: ["grid", "list"],
			controls: { search: "search" },
			summary: { image: null, subtitle: null },
			subject: {
				entityAlias: "browserEntity",
				schemas: input.schemas ?? defaultAuthoredSubjectSchemas,
			},
			...input.settings,
		},
		dataSources: input.dataSources ?? {
			parameters: inputs.schema,
			...document({
				entities: rows(entity, {
					where,
					limit: 2,
					orderBy: [ascending(column(entity, "name")), ascending(column(entity, "id"))],
					fields: [
						field("name", column(entity, "name")),
						field("entitySchemaSlug", column(entity, "entitySchemaSlug")),
					],
				}),
			}),
		},
	};
};
