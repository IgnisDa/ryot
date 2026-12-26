import { describe, expect, it } from "bun:test";

import { executeRyotqlRecipe } from "@ryot-io/plugin-backend-sdk/core";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { entityReadRecipe, type PluginExecutionRequest } from "@ryot-io/plugin-kit/ryotql";

const rowsResponse = {
	data: {
		entities: {
			type: "rows" as const,
			pageInfo: { limit: 100, hasMore: false, nextCursor: null },
			items: [
				{
					name: "Item",
					id: "entity-1",
					externalId: null,
					providerId: null,
					populatedAt: null,
					entitySchemaSlug: "item",
					properties: { pages: 320 },
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-02T00:00:00Z",
					entitySchemaPluginId: "item-owner",
				},
			],
		},
	},
};

describe("RyotQL sandbox SDK", () => {
	it("executes and decodes a prepared recipe", () => {
		const recipe = entityReadRecipe;
		const executeRyotql = (request: PluginExecutionRequest) => {
			expect(request).toEqual({
				arguments: { entityIds: ["entity-1"] },
				source: { kind: "inline", document: recipe.document },
			});
			return Effect.succeed(rowsResponse);
		};

		return expect(
			Effect.runPromise(executeRyotqlRecipe(executeRyotql, recipe, { entityIds: ["entity-1"] })),
		).resolves.toMatchObject({ items: [{ id: "entity-1", properties: { pages: 320 } }] });
	});

	it("lifts recipe decoder failures into Effect", () => {
		const recipe = entityReadRecipe;

		return expect(
			Effect.runPromise(
				executeRyotqlRecipe(
					() => Effect.succeed({ data: { entities: { type: "aggregate" } } }),
					recipe,
					{ entityIds: ["entity-1"] },
				),
			),
		).rejects.toBeTruthy();
	});
});
