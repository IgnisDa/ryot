import { expect, it } from "bun:test";

import { collectionFieldsToPropertySchema } from "@ryot-io/contract/modules/collections/fields";
import type { BrowseField } from "@ryot-io/contract/modules/filters/browse";
import type { Filter } from "@ryot-io/contract/modules/filters/schemas";
import { encodeEntitySourceReference } from "@ryot-io/contract/modules/ryotql/entity-source";
import { EntityId } from "@ryot-io/contract/schema/brands";
import { castNumber, column, count, eq, jsonPath, table } from "@ryot-io/ryotql";
import {
	collectionMembersCountRecipe,
	collectionMembersRecipe,
} from "@ryot-io/ryotql-recipes/collections";
import { savedViewDataSourceAccess, validateRyotQLDocument } from "@ryot-io/ryotql/validator";
import { DateTime, Result } from "effect";

import { bindControlFixture } from "./controls.test-support";

const now = DateTime.makeUnsafe("2026-03-10T12:00:00.000Z");
const subject = table("entity", "subject");
const linked = table("relationship", "relationship");

const text = (key: string) => ({ key: `test.${key}`, namespace: "kernel" });

const rating = (property: string): BrowseField => ({
	key: "rating",
	kind: "value",
	type: "number",
	label: text("rating"),
	expression: castNumber(jsonPath(column(subject, "properties"), property)),
	sort: {
		label: text("rating"),
		defaultDirection: "desc",
		ascending: text("lowest-rated"),
		descending: text("highest-rated"),
	},
});

const links: BrowseField = {
	key: "links",
	kind: "value",
	type: "number",
	label: text("links"),
	expression: count(linked, { where: eq(column(linked, "sourceEntityId"), column(subject, "id")) }),
	sort: {
		label: text("links"),
		defaultDirection: "desc",
		descending: text("most-links"),
		ascending: text("fewest-links"),
	},
};

const fields = {
	schemas: [
		{ pluginId: null, slug: "collection", browse: { fields: [rating("a"), links] } },
		{ slug: "note", pluginId: null, browse: { fields: [rating("b")] } },
	],
	membershipPropertiesSchema: collectionFieldsToPropertySchema([
		{ key: "notes", type: "text", label: "Notes", required: false },
		{ key: "score", label: "Score", type: "number", required: false },
	]),
	groups: {
		pageInfo: { limit: 100, hasMore: false, nextCursor: null },
		items: [
			{
				count: 1,
				ownerPluginId: null,
				ownerPackageId: null,
				entitySchemaSlug: "collection",
				typeLabel: { namespace: "kernel", key: "definition.entity-schema.collection" },
			},
		],
	},
};

const filters: readonly Filter[] = [
	{ operator: "anyOf", field: "member-type", values: ["/collection"] },
	{ values: ["c1"], operator: "anyOf", field: "collections" },
	{ operator: "empty", field: "collections" },
	{ days: 7, field: "date-added", operator: "withinLastDays" },
	{ value: "n", operator: "contains", field: "membership.notes" },
	{ min: 1, max: 5, operator: "between", field: "membership.score" },
	{ field: "rating", operator: "empty" },
	{ value: 2, field: "links", operator: "gte" },
	{
		type: "and",
		filters: [
			{ operator: "noneOf", field: "member-type", values: ["/collection"] },
			{ operator: "notEmpty", field: "membership.score" },
			{ values: ["c1"], operator: "anyOf", field: "collections" },
			{ value: 1, operator: "eq", field: "links" },
		],
	},
];

it("validates collection member and count documents with every filter field", () => {
	for (const filter of filters) {
		const input = { fields };
		expect(
			validateRyotQLDocument(
				Result.getOrThrow(
					bindControlFixture({
						now,
						filter,
						document: collectionMembersRecipe(input).document,
						schemas: fields.schemas.map((entry) =>
							Object.assign({}, entry, { packageId: null, pluginScope: null, isEffective: true }),
						),
						arguments: {
							searchText: "x",
							collectionId: "c0",
							source: encodeEntitySourceReference({
								kind: "collection",
								collectionId: EntityId.make("c0"),
							}),
						},
					}),
				).document,
				savedViewDataSourceAccess,
			).error,
			JSON.stringify(filter),
		).toBeNull();
		expect(
			validateRyotQLDocument(
				Result.getOrThrow(
					bindControlFixture({
						now,
						filter,
						document: collectionMembersCountRecipe(input).document,
						schemas: fields.schemas.map((entry) =>
							Object.assign({}, entry, { packageId: null, pluginScope: null, isEffective: true }),
						),
						arguments: {
							searchText: "x",
							collectionId: "c0",
							source: encodeEntitySourceReference({
								kind: "collection",
								collectionId: EntityId.make("c0"),
							}),
						},
					}),
				).document,
				savedViewDataSourceAccess,
			).error,
			JSON.stringify(filter),
		).toBeNull();
	}
});

it("validates every collection member sort", () => {
	for (const sort of ["name-asc", "date-added-desc", "rating-desc", "links-asc"]) {
		expect(
			validateRyotQLDocument(
				Result.getOrThrow(
					bindControlFixture({
						now,
						sort,
						document: collectionMembersRecipe({ fields }).document,
						schemas: fields.schemas.map((entry) =>
							Object.assign({}, entry, { packageId: null, pluginScope: null, isEffective: true }),
						),
						arguments: {
							collectionId: "c0",
							source: encodeEntitySourceReference({
								kind: "collection",
								collectionId: EntityId.make("c0"),
							}),
						},
					}),
				).document,
				savedViewDataSourceAccess,
			).error,
			sort,
		).toBeNull();
	}
});
