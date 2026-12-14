import type { ContractRequest } from "@ryot-io/contract/client";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type { AuthoredEntityBrowserSavedViewSettings } from "@ryot-io/contract/modules/saved-views/schemas";
import { EntitySchemaSlug } from "@ryot-io/contract/schema/brands";
import { fixturePlugin } from "@ryot-io/fixture-plugin";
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
			addAction: null,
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

export const collectionWorkflowRendererSource = `
import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import { EntityResults, usePageContext } from "@ryot-io/plugin-client-sdk/plugin";
import { createRyotQuery, paginationItems, useRyotInfiniteQuery } from "@ryot-io/plugin-client-sdk/react";
import { and, ascending, column, defineRecipe, eq, groupAscending, join, literal, nextPageCursor, parameters, selectedAggregate, selectedField, selectedMeasure, selectedRows, table, type Recipe } from "@ryot-io/plugin-kit/ryotql";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import { LoadMoreButton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import PokemonPicker from "@ryot-io/plugins/fixture/pokemon-picker";
import WorkoutRowPresentation from "@ryot-io/plugins/fitness/workout-row";
import ShowProgress from "@ryot-io/plugins/media/show-progress";
import ShowRowPresentation from "@ryot-io/plugins/media/show-row";

const Settings = Schema.Struct({ collectionId: Schema.String, pageSize: Schema.Number });
const importedDomainPresentations = [ShowRowPresentation, WorkoutRowPresentation];
type CollectionPageInput = {
  readonly collectionId: string;
  readonly pageSize: number;
  readonly after: string | undefined;
};
const syncStatus = (status: string): "pending" | "ready" | "none" =>
  status === "pending" || status === "ready" ? status : "none";

const collectionPageRecipe = (() => {
  const input = parameters({ fields: { collectionId: { type: "string", label: { key: "parameter.collection" }, description: "Collection identity", validation: { required: true } } } });
  const membership = table("relationship", "collectionMembership");
  const entity = table("entity", "collectionEntity");
  const ownerPlugin = table("plugin", "ownerPlugin");
  const joins = [
    join("inner", entity, eq(column(membership, "sourceEntityId"), column(entity, "id"))),
    join("left", ownerPlugin, eq(column(entity, "entitySchemaPluginId"), column(ownerPlugin, "id"))),
  ];
  const where = and(
    eq(column(membership, "targetEntityId"), input.value("collectionId")),
    eq(column(membership, "relationshipSchemaSlug"), literal("member-of")),
  );
  return defineRecipe({
    parameters: input.schema,
    queries: {
      members: selectedRows(membership, {
        joins,
        where,
        limit: 20,
        orderBy: [ascending(column(entity, "name")), ascending(column(entity, "id"))],
        selection: {
          entityId: selectedField(column(entity, "id"), Schema.String),
          name: selectedField(column(entity, "name"), Schema.NullOr(Schema.String)),
          ownerPluginId: selectedField(column(entity, "entitySchemaPluginId"), Schema.NullOr(Schema.String)),
          entitySchemaSlug: selectedField(column(entity, "entitySchemaSlug"), Schema.String),
          populationStatus: selectedField(column(entity, "populationStatus"), Schema.String),
          translationStatus: selectedField(column(entity, "translationStatus"), Schema.String),
        },
      }),
      grouped: selectedAggregate(membership, {
        joins,
        where,
        groupBy: {
          ownerPluginId: selectedField(column(entity, "entitySchemaPluginId"), Schema.NullOr(Schema.String)),
          ownerPackageId: selectedField(column(ownerPlugin, "packageId"), Schema.NullOr(Schema.String)),
          schemaSlug: selectedField(column(entity, "entitySchemaSlug"), Schema.String),
        },
        measures: { count: selectedMeasure({ function: "count" }, Schema.Number) },
        orderBy: [groupAscending("ownerPluginId"), groupAscending("schemaSlug")],
        limit: 100,
      }),
    },
    map: ({ members, grouped }) => Result.succeed({
      grouped: grouped.items,
      members: {
        ...members,
        items: members.items.map((member) => ({
          ...member,
          populationStatus: syncStatus(member.populationStatus),
          translationStatus: syncStatus(member.translationStatus),
        })),
      },
    }),
  });
})();

type CollectionPageData = Recipe.Success<typeof collectionPageRecipe>;
const collectionPageQuery = createRyotQuery<CollectionPageInput, CollectionPageData>(
  ({ client, input }) => client.data.query(collectionPageRecipe, { collectionId: input.collectionId }, { pages: { members: { after: input.after, limit: input.pageSize } } }),
  { cancelOnUnmount: true },
);
const schemaLabel = (group: CollectionPageData["grouped"][number]) => {
  if (group.ownerPackageId === ${JSON.stringify(fixturePlugin.metadata.packageId)} && group.schemaSlug === "pokemon") return "Pokemon";
  if (group.ownerPluginId === null && group.schemaSlug === "collection") return "Collections";
  return group.ownerPackageId === null ? group.schemaSlug : group.ownerPackageId + " / " + group.schemaSlug;
};

const CollectionPage = ({ collectionId, pageSize }: typeof Settings.Type) => {
  const page = useRyotInfiniteQuery(collectionPageQuery, { collectionId, pageSize }, {
    initialPageParam: undefined,
    getPageInput: (input, after: string | undefined) => ({ ...input, after }),
    getNextPageParam: (page) => nextPageCursor(page.members),
  });
  const last = page.data;
  const grouped = last?.grouped;
  const items = paginationItems(page.pages, (page) => page.members.items, (item) => item.entityId);
  const total = grouped?.reduce((sum, group) => sum + group.count, 0) ?? 0;
  return (
    <PluginScreenFrame title="Collection dashboard">
      <div className="flex flex-col gap-5 text-text" data-domain-presentations={importedDomainPresentations.length}>
        <ShowProgress name="Dashboard show summary" totalEpisodes={1} watchedEpisodes={0} />
        <section aria-labelledby="collection-summary">
          <h2 id="collection-summary" className="font-display text-xl">Collection summary</h2>
          <p>{total} total</p>
          <p>{items.filter((item) => item.populationStatus === "pending" || item.translationStatus === "pending").length} syncing</p>
          {grouped?.map((group) => (
            <p key={JSON.stringify([group.ownerPluginId, group.schemaSlug])}>{group.count} {schemaLabel(group)}</p>
          ))}
        </section>
        {!last && page.status === "pending" ? <StatusMessage tone="pending">Loading collection...</StatusMessage> : null}
        {page.status === "error" ? <StatusMessage tone="error">Collection failed to load.</StatusMessage> : null}
        {last ? (
          <>
            <EntityResults layout="list" references={items} viewContext={{ collectionId }} />
            {page.hasNextPage ? (
              <LoadMoreButton
                label="Load next page"
                isFetchingNextPage={page.isFetchingNextPage}
                disabled={page.isFetching}
                onClick={page.fetchNextPage}
              />
            ) : null}
          </>
        ) : null}
        <PokemonPicker />
      </div>
    </PluginScreenFrame>
  );
};

export default function Page() {
  const decoded = Schema.decodeUnknownResult(Settings)(usePageContext().settings);
  return Result.isFailure(decoded)
    ? <StatusMessage tone="error">Invalid collection workflow settings.</StatusMessage>
    : <CollectionPage {...decoded.success} />;
}
`;
