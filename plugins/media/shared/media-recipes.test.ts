import { describe, expect, it } from "bun:test";

import { column, eq, isNull, literal, table } from "@ryot-io/plugin-kit/ryotql";
import { bindRecipe, rowsResult } from "@ryot-io/ryotql-recipes/test-utils";
import { arrayContaining } from "@ryot-io/testing/matchers";

import {
	flatFixtureRecipes,
	flatUngroupedFixtureRecipes,
} from "../tests/client/flat-media/recipes";
import { mediaReviewActivityRecipe } from "./media-recipes";

const singleRows = (items: readonly Record<string, unknown>[]) =>
	rowsResult(items, { limit: 1, hasMore: false, nextCursor: null });

const activityRows = (items: readonly Record<string, unknown>[]) =>
	rowsResult(
		items.map((item) => ({ position: null, consumptionProcessing: "ready", ...item })),
		{ limit: 60, hasMore: false, nextCursor: null },
	);
const SUMMARY_RECIPE = bindRecipe(
	flatFixtureRecipes.summaryRecipe({ reference: { kind: "self" } }),
	{ entityId: "media-1" },
);
const OVERVIEW_RECIPE = bindRecipe(
	flatFixtureRecipes.overviewRecipe({ reference: { kind: "self" } }),
	{ entityId: "media-1" },
);
const ACTIVITY_RECIPE = bindRecipe(
	flatFixtureRecipes.activityRecipe({ reference: { kind: "self" } }),
	{ entityId: "media-1" },
);

const fieldKeys = (fields: readonly object[]) =>
	fields.map((field) => ("key" in field ? field.key : null));

describe("media flat recipes", () => {
	it("includes the subject's genres through its declared relationship", () => {
		const summary = SUMMARY_RECIPE.document.queries["summary"];
		if (summary?.output.type !== "rows") {
			throw new Error("Expected a summary rows query");
		}
		const genres = summary.output.include?.find((include) => include.key === "genres");
		if (genres === undefined || !("fields" in genres)) {
			throw new Error("Expected the genres include");
		}

		expect(genres).toMatchObject({ limit: 100, key: "genres" });
		expect(fieldKeys(genres.fields)).toEqual(["id", "name"]);
		expect(genres.joins?.[0]).toMatchObject({
			type: "inner",
			table: { alias: "genreRelationship" },
			on: {
				right: { field: "id", tableAlias: "genre" },
				left: { field: "targetEntityId", tableAlias: "genreRelationship" },
			},
		});
		expect(genres.orderBy).toMatchObject([
			{ direction: "asc", expr: { field: "name", tableAlias: "genre" } },
			{ direction: "asc", expr: { field: "id", tableAlias: "genre" } },
		]);
		expect(genres.where).toMatchObject({
			type: "and",
			predicates: [
				{
					predicates: [
						{ right: { value: "genre", type: "literal" } },
						{
							left: { field: "entitySchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
				{
					right: { field: "id", tableAlias: "entity" },
					left: { field: "sourceEntityId", tableAlias: "genreRelationship" },
				},
				{
					predicates: [
						{ right: { type: "literal", value: "fixture-to-genre" } },
						{
							left: { field: "relationshipSchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
			],
		});
	});

	it("decodes an entity of another schema as an absent summary with its schema slug", () => {
		expect(
			SUMMARY_RECIPE.decode({
				data: { summary: singleRows([]), requested: singleRows([{ schemaSlug: "show" }]) },
			}),
		).toMatchObject({ success: { summary: null, entitySchemaSlug: "show" } });
	});

	it("reads credits and recommendations from the schema side of each relationship", () => {
		const { people, companies, recommendations } = OVERVIEW_RECIPE.document.queries;
		if (
			people?.output.type !== "rows" ||
			companies?.output.type !== "rows" ||
			recommendations?.output.type !== "rows"
		) {
			throw new Error("Expected the overview rows queries");
		}

		expect(people.joins?.[0]).toMatchObject({
			on: {
				right: { field: "id", tableAlias: "person" },
				left: { field: "sourceEntityId", tableAlias: "personRelationship" },
			},
		});
		expect(people.where).toMatchObject({
			predicates: arrayContaining([
				isNull(column(table("entity", "person"), "restriction")),
				eq(
					column(table("relationship", "personRelationship"), "targetEntityId"),
					literal("media-1"),
				),
			]),
		});
		expect(companies.where).toMatchObject({
			predicates: arrayContaining([isNull(column(table("entity", "company"), "restriction"))]),
		});
		expect(recommendations.joins?.[0]).toMatchObject({
			on: {
				right: { field: "id", tableAlias: "suggested" },
				left: { field: "targetEntityId", tableAlias: "suggestionRelationship" },
			},
		});
		expect(recommendations.where).toMatchObject({
			predicates: arrayContaining([
				isNull(column(table("entity", "suggested"), "restriction")),
				eq(
					column(table("relationship", "suggestionRelationship"), "sourceEntityId"),
					literal("media-1"),
				),
			]),
		});
	});

	it("selects each group the subject belongs to once, however many links reach it", () => {
		const groups = OVERVIEW_RECIPE.document.queries["groups"];
		if (groups?.output.type !== "rows") {
			throw new Error("Expected a groups rows query");
		}

		expect(groups.from).toMatchObject({ table: "entity", alias: "fixtureGroup" });
		expect(groups.joins ?? []).toEqual([]);
		expect(groups.where).toMatchObject({
			predicates: [
				{
					predicates: [
						{ right: { type: "literal", value: "fixture-group" } },
						{
							left: { field: "entitySchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
				{
					type: "exists",
					query: {
						from: { table: "relationship", alias: "fixtureGroupRelationship" },
						where: {
							predicates: [
								{
									right: { field: "id", tableAlias: "fixtureGroup" },
									left: { field: "sourceEntityId", tableAlias: "fixtureGroupRelationship" },
								},
								{
									right: { type: "literal", value: "media-1" },
									left: { field: "targetEntityId", tableAlias: "fixtureGroupRelationship" },
								},
								{
									predicates: [
										{ right: { type: "literal", value: "fixture-group-to-fixture" } },
										{
											left: { field: "relationshipSchemaPluginId" },
											right: { type: "pluginId", reference: { kind: "self" } },
										},
									],
								},
							],
						},
					},
				},
			],
		});
	});

	it("excludes the subject from its own group rail and orders the rest", () => {
		const group = OVERVIEW_RECIPE.document.queries["groups"];
		if (group?.output.type !== "rows") {
			throw new Error("Expected a group rows query");
		}
		const members = group.output.include?.[0];
		if (members === undefined || !("fields" in members)) {
			throw new Error("Expected the group members include");
		}

		expect(members).toMatchObject({ limit: 20, key: "members" });
		expect(members.where).toMatchObject({
			predicates: [
				{
					predicates: [
						{ right: { type: "literal", value: "fixture" } },
						{
							left: { field: "entitySchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
				{ type: "isNull", expr: { field: "restriction", tableAlias: "groupMember" } },
				{
					operator: "neq",
					right: { type: "literal", value: "media-1" },
					left: { field: "id", tableAlias: "groupMember" },
				},
				{},
				{},
			],
		});
		expect(members.orderBy[0]).toMatchObject({
			direction: "asc",
			expr: { type: "cast", target: "number", expr: { path: ["order"], type: "jsonPath" } },
		});
		expect(fieldKeys(members.fields)).toEqual([
			"id",
			"name",
			"image",
			"populationStatus",
			"translationStatus",
			"relatedPopulationStatus",
			"isInMediaLibrary",
		]);
	});

	it("appends the schema's own activity event fields to the shared event selection", () => {
		const activity = bindRecipe(
			flatUngroupedFixtureRecipes.activityRecipe({ reference: { kind: "self" } }),
			{ entityId: "media-1" },
		);
		const events = activity.document.queries["events"];
		if (events?.output.type !== "rows") {
			throw new Error("Expected an events rows query");
		}

		expect(fieldKeys(events.output.fields)).toEqual([
			"id",
			"entityId",
			"occurredAt",
			"sessionEntityId",
			"properties",
			"createdAt",
			"text",
			"rating",
			"isSpoiler",
			"consumedOn",
			"timeSpent",
			"startedOn",
			"dateUnknown",
			"progressPercent",
			"eventSchemaSlug",
			"position",
			"fixtureChapter",
		]);
		expect(
			activity.decode({
				data: {
					collectionEvents: activityRows([]),
					totals: activityRows([
						{ completionCount: 0, consumedAmount: null, unknownAmountCount: 0 },
					]),
					events: activityRows([
						{
							text: null,
							rating: null,
							properties: {},
							timeSpent: null,
							isSpoiler: null,
							startedOn: null,
							consumedOn: null,
							dateUnknown: null,
							fixtureChapter: 45,
							progressPercent: 62,
							entityId: "entity-1",
							id: "media-progress",
							sessionEntityId: null,
							eventSchemaSlug: "progress",
							createdAt: "2024-02-03T10:00:00.000Z",
							occurredAt: "2024-02-03T09:00:00.000Z",
						},
					]),
				},
			}),
		).toMatchObject({
			success: { events: [{ kind: "media", fixtureChapter: 45, id: "media-progress" }] },
		});
	});

	it("reads canonical quantities and missing coverage", () => {
		const totals = ACTIVITY_RECIPE.document.queries["totals"];
		if (totals?.output.type !== "rows") {
			throw new Error("Expected a totals rows query");
		}
		const { fields } = totals.output;
		const fieldOf = (key: string) => fields.find((field) => "key" in field && field.key === key);
		const amount = fieldOf("consumedAmount");
		const unknown = fieldOf("unknownAmountCount");
		if (
			amount === undefined ||
			unknown === undefined ||
			!("expr" in amount) ||
			!("expr" in unknown)
		) {
			throw new Error("Expected the totals aggregates");
		}

		expect(amount.expr).toMatchObject({
			type: "aggregate",
			aggregation: { function: "sum", expr: { type: "arithmetic" } },
		});
		expect(unknown.expr).toMatchObject({ type: "aggregate", aggregation: { function: "count" } });
		expect(JSON.stringify(unknown.expr)).toContain('"contribution","minutes","missing"');
	});

	it("merges item and collection events into one descending order", () => {
		expect(
			ACTIVITY_RECIPE.decode({
				data: {
					totals: activityRows([
						{ completionCount: 1, consumedAmount: 169, unknownAmountCount: 0 },
					]),
					collectionEvents: activityRows([
						{
							id: "collection-added",
							collectionName: "Watchlist",
							collectionId: "collection-1",
							createdAt: "2024-02-02T10:00:00.000Z",
							occurredAt: "2024-02-02T09:00:00.000Z",
							eventSchemaSlug: "add-entity-to-collection",
						},
					]),
					events: activityRows([
						{
							text: null,
							rating: null,
							properties: {},
							timeSpent: null,
							isSpoiler: null,
							startedOn: null,
							dateUnknown: null,
							progressPercent: 42,
							entityId: "entity-1",
							id: "media-progress",
							sessionEntityId: null,
							consumedOn: ["Jellyfin"],
							eventSchemaSlug: "progress",
							createdAt: "2024-02-03T10:00:00.000Z",
							occurredAt: "2024-02-03T09:00:00.000Z",
						},
					]),
				},
			}),
		).toMatchObject({
			success: {
				truncated: false,
				completionCount: 1,
				consumedAmount: 169,
				unknownAmountCount: 0,
				events: [
					{ kind: "media", progressPercent: 42, id: "media-progress", consumedOn: ["Jellyfin"] },
					{ kind: "collection", progressPercent: null, id: "collection-added" },
				],
			},
		});
	});
});
const REVIEW_ACTIVITY_RECIPE = bindRecipe(
	mediaReviewActivityRecipe({ slug: "reviewed", alias: "reviewed" })({
		reference: { kind: "self" },
	}),
	{ entityId: "reviewed-1" },
);

describe("media review activity recipe", () => {
	it("counts and lists only review events", () => {
		const events = REVIEW_ACTIVITY_RECIPE.document.queries["events"];
		const totals = REVIEW_ACTIVITY_RECIPE.document.queries["totals"];
		if (events?.output.type !== "rows" || totals?.output.type !== "rows") {
			throw new Error("Expected the events and totals rows queries");
		}

		expect(events.where).toMatchObject({
			predicates: [
				{
					left: { field: "eventSchemaPluginId" },
					right: { type: "pluginId", reference: { kind: "self" } },
				},
				{},
				{ type: "in", values: [{ value: "review" }, { value: "add-to-media-library" }] },
			],
		});
		expect(JSON.stringify(totals.output.fields)).toContain('"value":"review"');
		expect(fieldKeys(events.output.fields)).toEqual([
			"id",
			"entityId",
			"occurredAt",
			"sessionEntityId",
			"properties",
			"createdAt",
			"text",
			"rating",
			"isSpoiler",
			"eventSchemaSlug",
		]);
	});
});
