import {
	ENTITY_PRESENTATION_FIELD,
	EntityPresentationPayload,
} from "@ryot-io/contract/modules/entities/presentation";
import type { BrowseField } from "@ryot-io/contract/modules/filters/browse";
import { BROWSE_SUBJECT_ALIAS } from "@ryot-io/contract/modules/filters/browse";
import {
	ownerIdentityReference,
	SavedViewReference,
} from "@ryot-io/contract/modules/plugins/references";
import { relationshipEnds } from "@ryot-io/contract/modules/relationships/orientation";
import type { ScalarExpression } from "@ryot-io/contract/modules/ryotql/authored";
import { rowsResultSchema } from "@ryot-io/contract/modules/ryotql/language";
import { SavedViewRenderer } from "@ryot-io/contract/modules/saved-views/schemas";
import { EntityId, type PluginId } from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { DisplayText, Message } from "@ryot-io/i18n/message";
import {
	and,
	ascending,
	column,
	countAll,
	defineRecipe,
	entitySchemaPredicate,
	eq,
	groupAscending,
	inArray,
	isNull,
	join,
	literal,
	not,
	relationshipSchemaPredicate,
	selectedAggregate,
	selectedField,
	selectedOptionalRow,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { Result, Schema } from "effect";

import { ENTITY_IDS_PAGE_SIZE } from "./browse";

const subject = table("entity", BROWSE_SUBJECT_ALIAS);

const selectedIds = (ids: readonly string[]) => ({
	limit: ENTITY_IDS_PAGE_SIZE,
	orderBy: [ascending(column(subject, "id"))],
	where: inArray(column(subject, "id"), ids.map(literal)),
});

/** The identity, restriction and cover of up to a page of entities. */
export const publishedSubjectsRecipe = (ids: readonly string[]) => {
	const rows = selectedRows(subject, {
		...selectedIds(ids),
		presentation: { entityId: "id", scope: "entity" },
		selection: {
			id: selectedField(column(subject, "id"), EntityId),
			name: selectedField(column(subject, "name"), Schema.String),
			schemaSlug: selectedField(column(subject, "entitySchemaSlug"), Schema.String),
			restriction: selectedField(column(subject, "restriction"), Schema.NullOr(Message)),
			pluginId: selectedField(
				column(subject, "entitySchemaPluginId"),
				Schema.NullOr(Schema.String),
			),
		},
	});
	return defineRecipe({
		map: ({ subjects }) => Result.succeed(subjects),
		queries: {
			subjects: {
				document: rows.document,
				decodeResult: (result: unknown) =>
					Result.flatMap(rows.decodeResult(result), (page) =>
						Result.map(
							Schema.decodeUnknownResult(
								rowsResultSchema(
									Schema.Struct({
										[ENTITY_PRESENTATION_FIELD]: Schema.NullOr(EntityPresentationPayload),
									}),
								),
							)(result),
							(raw) =>
								page.items.map((row, index) => ({
									...row,
									presentation: raw.items[index]?.[ENTITY_PRESENTATION_FIELD] ?? null,
								})),
						),
					),
			},
		},
	});
};

const decodeValues = Schema.decodeUnknownResult(
	rowsResultSchema(Schema.Record(Schema.String, JsonValue)),
);

/** The values of browse expressions for up to a page of entities, by the position of each expression. */
export const publishedValuesRecipe = (
	ids: readonly string[],
	expressions: readonly ScalarExpression[],
) =>
	defineRecipe({
		map: ({ values }) =>
			Result.succeed(
				values.items.map((row) => ({
					id: row["id"],
					values: expressions.map((_, index) => row[`value${index}`] ?? null),
				})),
			),
		queries: {
			values: {
				decodeResult: (result: unknown) => decodeValues(result),
				document: selectedRows(subject, {
					...selectedIds(ids),
					selection: {
						...Object.fromEntries(
							expressions.map((expression, index) => [
								`value${index}`,
								selectedField(expression, JsonValue),
							]),
						),
						id: selectedField(column(subject, "id"), EntityId),
					},
				}).document,
			},
		},
	});

/** The names of the entities a relationship browse field links to each of a page of entities. */
export const publishedLinksRecipe = (
	ids: readonly string[],
	field: Extract<BrowseField, { kind: "relationship" }>,
) => {
	const link = table("relationship", "link");
	const related = table("entity", "related");
	const ends = relationshipEnds(field.direction);
	return defineRecipe({
		map: ({ links }) => Result.succeed(links),
		queries: {
			links: selectedRows(link, {
				limit: ENTITY_IDS_PAGE_SIZE,
				joins: [
					join(
						"inner",
						related,
						eq(column(link, `${ends.related}EntityId`), column(related, "id")),
					),
				],
				orderBy: [
					ascending(column(link, `${ends.anchor}EntityId`)),
					ascending(column(related, "name")),
					ascending(column(related, "id")),
				],
				selection: {
					name: selectedField(column(related, "name"), Schema.String),
					id: selectedField(column(link, `${ends.anchor}EntityId`), EntityId),
				},
				where: and(
					relationshipSchemaPredicate(
						link,
						field.relationship.slug,
						ownerIdentityReference(field.relationship.owner),
					),
					inArray(column(link, `${ends.anchor}EntityId`), ids.map(literal)),
					isNull(column(related, "restriction")),
				),
			}),
		},
	});
};

export const decodePublishedPart = Schema.decodeUnknownResult(
	rowsResultSchema(Schema.Struct({ id: EntityId, name: Schema.String })),
);

const savedView = table("savedView", "savedView");

const savedViewSelection = {
	name: selectedField(column(savedView, "name"), DisplayText),
	icon: selectedField(column(savedView, "icon"), Schema.String),
	renderer: selectedField(column(savedView, "renderer"), SavedViewRenderer),
	reference: selectedField(column(savedView, "reference"), SavedViewReference),
};

const isList = ({ renderer }: { readonly renderer: SavedViewRenderer }) =>
	renderer.kind === "kernel" &&
	(renderer.name === "entity-browser" || renderer.name === "collection-browser");

/** Visible saved views that list entities. */
export const publishableViewsRecipe = defineRecipe({
	map: ({ views }) => Result.succeed({ ...views, items: views.items.filter(isList) }),
	queries: {
		views: selectedRows(savedView, {
			limit: 100,
			selection: savedViewSelection,
			where: not(eq(column(savedView, "isHidden"), literal(true))),
			orderBy: [
				ascending(column(savedView, "packageId")),
				ascending(column(savedView, "sortOrder")),
				ascending(column(savedView, "slug")),
			],
		}),
	},
});

/** One visible saved view that lists entities, with everything that decides what it lists. */
export const publishedViewRecipe = (reference: SavedViewReference) =>
	defineRecipe({
		map: ({ view }) => Result.succeed(view && isList(view) ? view : null),
		queries: {
			view: selectedOptionalRow(savedView, {
				orderBy: [ascending(column(savedView, "id"))],
				where: and(
					not(eq(column(savedView, "isHidden"), literal(true))),
					eq(column(savedView, "slug"), literal(reference.slug)),
					reference.kind === "plugin"
						? eq(column(savedView, "pluginId"), literal(reference.pluginId))
						: isNull(column(savedView, "pluginId")),
				),
				selection: {
					...savedViewSelection,
					sort: selectedField(column(savedView, "sort"), Schema.Unknown),
					filter: selectedField(column(savedView, "filter"), Schema.Unknown),
					settings: selectedField(column(savedView, "settings"), Schema.Unknown),
					arguments: selectedField(column(savedView, "arguments"), Schema.Unknown),
					dataSources: selectedField(column(savedView, "dataSources"), Schema.Unknown),
				},
			}),
		},
	});

/** Entities of one type to choose from, in name order. */
export const publishableItemsRecipe = (
	{ slug, pluginId }: { readonly slug: string; readonly pluginId: PluginId },
	limit: number,
) =>
	defineRecipe({
		map: ({ items }) => Result.succeed(items.items),
		queries: {
			items: selectedRows(subject, {
				limit,
				orderBy: [ascending(column(subject, "name")), ascending(column(subject, "id"))],
				where: and(
					isNull(column(subject, "restriction")),
					entitySchemaPredicate(subject, slug, { pluginId, kind: "local" }),
				),
				selection: {
					id: selectedField(column(subject, "id"), EntityId),
					name: selectedField(column(subject, "name"), Schema.String),
				},
			}),
		},
	});

/** The types the account has entities of. */
export const publishableTypesRecipe = defineRecipe({
	map: ({ types }) => Result.succeed(types.items),
	queries: {
		types: selectedAggregate(subject, {
			limit: 1000,
			measures: { count: countAll },
			where: isNull(column(subject, "restriction")),
			orderBy: [groupAscending("pluginId"), groupAscending("slug")],
			groupBy: {
				slug: selectedField(column(subject, "entitySchemaSlug"), Schema.String),
				pluginId: selectedField(
					column(subject, "entitySchemaPluginId"),
					Schema.NullOr(Schema.String),
				),
			},
		}),
	},
});
