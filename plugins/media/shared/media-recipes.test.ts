import { describe, expect, it } from "bun:test";

import { bindRecipe, rowsResult } from "@ryot-io/ryotql-recipes/test-utils";

import { flatGroupRow, flatOverviewData } from "../tests/client/flat-media/overview-fixture";
import {
	flatFixtureRecipes,
	flatUngroupedFixtureRecipes,
} from "../tests/client/flat-media/recipes";
import { artworkSummaryFixture } from "../tests/client/summary-fixture";
import { mediaReviewActivityRecipe } from "./media-recipes";

const TMDB_NAME = { namespace: "media-owner", key: "provider.tmdb.name" };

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
const SUMMARY_ROW = {
	owned: false,
	...artworkSummaryFixture([]),

	id: "media-1",
	isCustom: false,
	publishYear: 1999,
	state: "complete",
	description: null,
	publishDate: null,
	restriction: null,
	isMonitored: false,
	name: "Fight Club",
	providerRating: 86.5,
	schemaSlug: "fixture",
	progressPercent: null,
	isInMediaLibrary: true,
	providerName: TMDB_NAME,
	providerCheckedAt: null,
	productionStatus: "Released",
	translationStatus: { state: "idle", availability: "none" },
	genres: { items: [], pageInfo: { limit: 100, hasMore: false } },
	populationStatus: { state: "succeeded", availability: "complete" },
	collections: { items: [], pageInfo: { limit: 6, hasMore: false } },
	relatedPopulationStatus: { state: "succeeded", availability: "complete" },
};

const fieldKeys = (fields: readonly object[]) =>
	fields.map((field) => ("key" in field ? field.key : null));

describe("media flat recipes", () => {
	it("selects the shared summary alongside the requested entity schema", () => {
		const summary = SUMMARY_RECIPE.document.queries["summary"];
		if (summary?.output.type !== "rows") {
			throw new Error("Expected a summary rows query");
		}

		expect(Object.keys(SUMMARY_RECIPE.document.queries)).toEqual(["requested", "summary"]);
		expect(summary.from).toMatchObject({ table: "entity", alias: "entity" });
		expect(fieldKeys(summary.output.fields)).toEqual([
			"providerCheckedAt",
			"id",
			"name",
			"schemaSlug",
			"restriction",
			"populationStatus",
			"translationStatus",
			"relatedPopulationStatus",
			"providerName",
			"description",
			"image",
			"backdropPreviewImage",
			"firstPreviewImage",
			"secondPreviewImage",
			"imageCount",
			"isMonitored",
			"isInMediaLibrary",
			"isCustom",
			"owned",
			"publishDate",
			"publishYear",
			"providerRating",
			"productionStatus",
			"state",
			"progressPercent",
		]);
		const isCustom = JSON.stringify(
			summary.output.fields.find((field) => "key" in field && field.key === "isCustom"),
		);
		expect(isCustom).toContain('"type":"and"');
		expect(isCustom).toContain('"field":"ownership"');
		expect(isCustom).toContain('"value":"own"');
		expect(isCustom).toContain('"type":"isNull"');
		expect(isCustom).toContain('"field":"providerId"');
		expect(summary.output.include?.[0]).toMatchObject({ limit: 6, key: "collections" });
		expect(summary.where).toMatchObject({
			type: "and",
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
				{},
			],
		});
	});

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

	it("decodes a summary with its flat lifecycle state", () => {
		expect(
			SUMMARY_RECIPE.decode({
				data: {
					requested: singleRows([{ schemaSlug: "fixture" }]),
					summary: singleRows([{ ...SUMMARY_ROW, progressPercent: 42, state: "in_progress" }]),
				},
			}),
		).toMatchObject({
			success: {
				entitySchemaSlug: "fixture",
				summary: { id: "media-1", progressPercent: 42, state: "in_progress" },
			},
		});
	});

	it("maps the bounded genre include and its page info onto the summary", () => {
		const genres = {
			pageInfo: { limit: 100, hasMore: true },
			items: [{ name: "Drama", id: "genre-drama" }],
		};

		expect(
			SUMMARY_RECIPE.decode({
				data: {
					summary: singleRows([{ ...SUMMARY_ROW, genres }]),
					requested: singleRows([{ schemaSlug: "fixture" }]),
				},
			}),
		).toMatchObject({ success: { summary: { genres } } });
	});

	it("rejects a summary whose lifecycle state is episodic", () => {
		expect(
			SUMMARY_RECIPE.decode({
				data: {
					requested: singleRows([{ schemaSlug: "fixture" }]),
					summary: singleRows([{ ...SUMMARY_ROW, state: "caught_up" }]),
				},
			})._tag,
		).toBe("Failure");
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
			predicates: [
				{
					predicates: [
						{ right: { type: "literal", value: "person" } },
						{
							left: { field: "entitySchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
				{ type: "isNull", expr: { field: "restriction", tableAlias: "person" } },
				{
					right: { type: "literal", value: "media-1" },
					left: { field: "targetEntityId", tableAlias: "personRelationship" },
				},
				{
					predicates: [
						{ right: { type: "literal", value: "person-to-fixture" } },
						{
							left: { field: "relationshipSchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
			],
		});
		expect(companies.where).toMatchObject({
			predicates: [
				{
					predicates: [
						{ right: { type: "literal", value: "company" } },
						{
							left: { field: "entitySchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
				{ type: "isNull", expr: { field: "restriction", tableAlias: "company" } },
				{ left: { field: "targetEntityId", tableAlias: "companyRelationship" } },
				{
					predicates: [
						{ right: { type: "literal", value: "company-to-fixture" } },
						{
							left: { field: "relationshipSchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
			],
		});
		expect(recommendations.joins?.[0]).toMatchObject({
			on: {
				right: { field: "id", tableAlias: "suggested" },
				left: { field: "targetEntityId", tableAlias: "suggestionRelationship" },
			},
		});
		expect(recommendations.where).toMatchObject({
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
				{ type: "isNull", expr: { field: "restriction", tableAlias: "suggested" } },
				{
					right: { type: "literal", value: "media-1" },
					left: { field: "sourceEntityId", tableAlias: "suggestionRelationship" },
				},
				{
					predicates: [
						{ right: { type: "literal", value: "media-suggestion" } },
						{
							left: { field: "relationshipSchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
			],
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

	it("decodes every group the subject belongs to", () => {
		const second = { ...flatGroupRow, id: "group-2", name: "Metroid Prime" };

		expect(
			OVERVIEW_RECIPE.decode({ data: flatOverviewData({ groups: [flatGroupRow, second] }) }),
		).toMatchObject({
			success: { groups: { items: [{ name: flatGroupRow.name }, { name: second.name }] } },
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

	it("decodes an item in no group as no groups", () => {
		expect(
			OVERVIEW_RECIPE.decode({
				data: {
					groups: activityRows([]),
					creators: singleRows([]),
					people: activityRows([]),
					companies: activityRows([]),
					recommendations: activityRows([]),
				},
			}),
		).toMatchObject({ success: { groups: { items: [] } } });
	});

	it("omits the group query entirely for a schema that declares no group", () => {
		const overview = bindRecipe(
			flatUngroupedFixtureRecipes.overviewRecipe({ reference: { kind: "self" } }),
			{ entityId: "media-1" },
		);
		expect(Object.keys(overview.document.queries)).toEqual([
			"companies",
			"people",
			"recommendations",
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

	it("tracks the item's own progress events alongside the lifecycle beats", () => {
		const events = ACTIVITY_RECIPE.document.queries["events"];
		if (events?.output.type !== "rows" || events.where?.type !== "and") {
			throw new Error("Expected a filtered events query");
		}

		expect(events.output.pagination).toMatchObject({ limit: 60 });
		expect(events.where.predicates.find((predicate) => predicate.type === "in")).toMatchObject({
			type: "in",
			values: [
				{ value: "add-to-media-library" },
				{ value: "backlog" },
				{ value: "on_hold" },
				{ value: "dropped" },
				{ value: "complete" },
				{ value: "review" },
				{ value: "item-complete" },
				{ value: "progress" },
				{ value: "list-state" },
			],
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

	it("selects the complete flat presentation from the saved-view row", () => {
		expect(fieldKeys(flatFixtureRecipes.presentationSource.fields)).toEqual([
			"id",
			"name",
			"schemaSlug",
			"restriction",
			"populationStatus",
			"translationStatus",
			"relatedPopulationStatus",
			"state",
			"image",
			"progressPercent",
			"publishDate",
			"publishYear",
			"productionStatus",
		]);
	});
});
const REVIEW_ACTIVITY_RECIPE = bindRecipe(
	mediaReviewActivityRecipe({ slug: "reviewed", alias: "reviewed" })({
		reference: { kind: "self" },
	}),
	{ entityId: "reviewed-1" },
);
const reviewActivityRows = (items: readonly Record<string, unknown>[], hasMore = false) =>
	rowsResult(items, { hasMore, limit: 60, nextCursor: hasMore ? "cursor" : null });

const decodeReviewActivity = (input: { readonly hasMore: boolean }) =>
	REVIEW_ACTIVITY_RECIPE.decode({
		data: {
			totals: reviewActivityRows([{ reviewCount: 1 }]),
			collectionEvents: reviewActivityRows([
				{
					id: "collection-added",
					collectionName: "Favourites",
					collectionId: "collection-1",
					createdAt: "2024-02-04T10:00:00.000Z",
					occurredAt: "2024-02-04T09:00:00.000Z",
					eventSchemaSlug: "add-entity-to-collection",
				},
			]),
			events: reviewActivityRows(
				[
					{
						rating: 80,
						text: "Great.",
						properties: {},
						isSpoiler: false,
						id: "entity-review",
						entityId: "entity-1",
						sessionEntityId: null,
						eventSchemaSlug: "review",
						createdAt: "2024-02-03T10:00:00.000Z",
						occurredAt: "2024-02-03T09:00:00.000Z",
					},
				],
				input.hasMore,
			),
		},
	});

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

	it("merges reviews and collection events newest first", () => {
		expect(decodeReviewActivity({ hasMore: false })).toMatchObject({
			success: {
				reviewCount: 1,
				truncated: false,
				events: [
					{ kind: "collection", id: "collection-added" },
					{ rating: 80, kind: "media", id: "entity-review" },
				],
			},
		});
	});

	it("reports the activity as truncated when a page has more events", () => {
		expect(decodeReviewActivity({ hasMore: true })).toMatchObject({ success: { truncated: true } });
	});
});
