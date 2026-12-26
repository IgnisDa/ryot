import { EntitySchemaBrowse } from "@ryot-io/contract/modules/filters/browse";
import type { BrowseSort, BrowseSortValueType } from "@ryot-io/contract/modules/filters/sort";
import {
	definitionOwner,
	ownerIdentityReference,
} from "@ryot-io/contract/modules/plugins/references";
import type { OutputControlField, TableReference } from "@ryot-io/contract/modules/ryotql/authored";
import type { RowsPageInfo } from "@ryot-io/contract/modules/ryotql/language";
import { EntitySchemaSlug } from "@ryot-io/contract/schema/brands";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	and,
	ascending,
	column,
	defineRecipe,
	eq,
	literal,
	or,
	type Recipe,
	schemaOwnerPredicate,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { readAllPages } from "@ryot-io/ryotql/paging";
import type { SortTarget } from "@ryot-io/ryotql/sort";
import { Array as Arr, Effect, Result, Schema } from "effect";

import { collectionsFilterField } from "./filters";

export const NAME_SORT_KEY = "name";

export const reservedBrowseFieldKeys: readonly string[] = [
	collectionsFilterField.key,
	NAME_SORT_KEY,
];

export const ENTITY_IDS_PAGE_SIZE = 100;

export type BrowseSortChoice = BrowseSort & {
	readonly key: string;
	readonly type: null | BrowseSortValueType;
};

export type EntityIdsResult = {
	readonly items: readonly string[];
	readonly pageInfo: typeof RowsPageInfo.Type;
};

export type BrowseSchema = {
	readonly slug: string;
	readonly pluginId: null | string;
	readonly browse: null | EntitySchemaBrowse;
};

const nameSort = {
	defaultDirection: "asc",
	label: kernelMessage("recipe.browse.name"),
	ascending: kernelMessage("recipe.browse.a-to-z"),
	descending: kernelMessage("recipe.browse.z-to-a"),
} as const satisfies BrowseSort;

export const nameSortTarget = (entity: TableReference): SortTarget => ({
	...nameSort,
	type: "text",
	key: NAME_SORT_KEY,
	branches: [{ value: column(entity, "name") }],
});

/** A query's `name` output as a text field sorted A–Z by default. */
export const nameOutputField: OutputControlField = {
	type: "text",
	kind: "value",
	field: "name",
	sort: nameSort,
	key: NAME_SORT_KEY,
	label: nameSort.label,
};

const schemaOwner = (schema: BrowseSchema) =>
	ownerIdentityReference(definitionOwner(schema.pluginId));

const definitions = table("entitySchema", "browseSchema");

export const entitySchemaBrowseRecipe = (input: {
	readonly schemas: readonly [
		{ readonly slug: string; readonly pluginId: null | string },
		...{ readonly slug: string; readonly pluginId: null | string }[],
	];
}) => {
	return defineRecipe({
		map: ({ schemas }) => Result.succeed(schemas),
		queries: {
			schemas: selectedRows(definitions, {
				limit: 100,
				orderBy: [ascending(column(definitions, "id"))],
				where: or(
					...input.schemas.map((schema) =>
						and(
							eq(column(definitions, "slug"), literal(schema.slug)),
							schemaOwnerPredicate(
								definitions,
								"pluginId",
								schemaOwner({ ...schema, browse: null }),
							),
						),
					),
				),
				selection: {
					slug: selectedField(column(definitions, "slug"), EntitySchemaSlug),
					pluginId: selectedField(column(definitions, "pluginId"), Schema.NullOr(Schema.String)),
					browse: selectedField(column(definitions, "browse"), Schema.NullOr(EntitySchemaBrowse)),
				},
			}),
		},
	});
};

export type EntitySchemaBrowseResult = Recipe.Success<ReturnType<typeof entitySchemaBrowseRecipe>>;

/** Every requested schema's browse declaration; one without a visible definition browses nothing. */
export const loadEntitySchemaBrowse = Effect.fn("loadEntitySchemaBrowse")(function* <E, R>(
	schemas: readonly Pick<BrowseSchema, "slug" | "pluginId">[],
	query: (
		recipe: ReturnType<typeof entitySchemaBrowseRecipe>,
		after: string | undefined,
	) => Effect.Effect<EntitySchemaBrowseResult, E, R>,
) {
	const results = yield* Effect.forEach(Arr.chunksOf(schemas, 100), (batch) => {
		const recipe = entitySchemaBrowseRecipe({ schemas: batch });
		return readAllPages((after) => query(recipe, after));
	});
	const rows = results.flatMap(({ items }) => items);
	return schemas.flatMap((requested): readonly BrowseSchema[] => {
		const matching = rows.filter(
			(row) => row.slug === requested.slug && row.pluginId === requested.pluginId,
		);
		return matching.length > 0
			? matching
			: [{ browse: null, slug: requested.slug, pluginId: requested.pluginId }];
	});
});
