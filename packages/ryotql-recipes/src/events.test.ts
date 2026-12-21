import { describe, expect, it } from "bun:test";

import { and, column, eq, gt, or, table } from "@ryot-io/ryotql";
import { assert } from "@ryot-io/testing/assert";
import { Result } from "effect";

import { eventIsAfter, eventOrderDescending } from "./event-expressions";
import { eventHistoryRecipe } from "./events";
import { bindRecipe, rowsResponse } from "./test-utils";

const pageInfo = { limit: 25, hasMore: false, nextCursor: null };
const event = {
	id: "event-1",
	entityId: "entity-1",
	sessionEntityId: null,
	entitySchemaSlug: "item",
	eventSchemaSlug: "review",
	properties: { rating: 5 },
	eventSchemaPluginId: "item-owner",
	createdAt: "2026-01-01T01:00:00+02:00",
	updatedAt: "2026-01-02T01:00:00+02:00",
	occurredAt: "2026-01-03T01:00:00+02:00",
};

const recipe = bindRecipe(
	eventHistoryRecipe({
		owner: { kind: "self" },
		entitySchemaSlugs: ["item", "record"],
		eventSchemaSlugs: ["review", "progress"],
	}),
	{ limit: 25, entityId: "entity-1" },
);

describe("event recipes", () => {
	it("uses the chronological total order for event expressions", () => {
		const current = table("event", "current");
		const boundary = table("event", "boundary");

		expect(eventOrderDescending(current)).toEqual([
			{ direction: "desc", expr: column(current, "occurredAt") },
			{ direction: "desc", expr: column(current, "createdAt") },
			{ direction: "desc", expr: column(current, "id") },
		]);
		const sameOccurrence = eq(column(current, "occurredAt"), column(boundary, "occurredAt"));
		expect(eventIsAfter(current, boundary)).toEqual(
			or(
				gt(column(current, "occurredAt"), column(boundary, "occurredAt")),
				and(sameOccurrence, gt(column(current, "createdAt"), column(boundary, "createdAt"))),
				and(
					sameOccurrence,
					eq(column(current, "createdAt"), column(boundary, "createdAt")),
					gt(column(current, "id"), column(boundary, "id")),
				),
			),
		);
	});

	it("prepares the joined history query and decodes plain event values", () => {
		const query = recipe.document.queries.events;
		assert(query);
		assert(query.output.type === "rows");

		expect(query.joins).toHaveLength(1);
		expect(query.output.pagination).toEqual({ limit: 25 });
		expect(query.where).toMatchObject({
			type: "and",
			predicates: [
				{
					left: { field: "entitySchemaPluginId" },
					right: { type: "pluginId", reference: { kind: "self" } },
				},
				{
					left: { field: "eventSchemaPluginId" },
					right: { type: "pluginId", reference: { kind: "self" } },
				},
				{ type: "in", expr: { field: "eventSchemaSlug" } },
				{ type: "in", expr: { field: "entitySchemaSlug" } },
				{ left: { field: "entityId" }, right: { value: "entity-1" } },
				{ type: "and", predicates: [] },
			],
		});
		expect(
			Result.getOrThrow(recipe.decode(rowsResponse("events", [event], pageInfo))),
		).toEqual<unknown>({
			pageInfo,
			items: [
				{
					...event,
					createdAt: "2025-12-31T23:00:00.000Z",
					updatedAt: "2026-01-01T23:00:00.000Z",
					occurredAt: "2026-01-02T23:00:00.000Z",
				},
			],
		});
	});
});
