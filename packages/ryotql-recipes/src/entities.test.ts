import { describe, expect, it } from "bun:test";

import { assert } from "@ryot-io/testing/assert";
import { it as effectIt } from "@voila.dev/effect-bun-test";
import { Effect, Result } from "effect";

import { entityWatchRecipe, loadEntityWatches } from "./entities";
import { bindRecipe, rowsResponse } from "./test-utils";

const pageInfo = { limit: 2, hasMore: false, nextCursor: null };
const item = {
	id: "entity-1",
	ownership: "global",
	externalId: "external-1",
	entitySchemaSlug: "unit",
	providerId: "provider-1",
	properties: { pages: 320 },
	entitySchemaPluginId: "plugin-fixture",
	populatedAt: "2026-10-23T10:15:30.123Z",
	assetStatus: { state: "idle", availability: "partial" },
	populationStatus: { state: "succeeded", availability: "complete" },
	translationStatus: { state: "succeeded", availability: "complete" },
	relatedPopulationStatus: { state: "queued", availability: "missing" },
};

describe("entity recipes", () => {
	it("filters watches by the requested IDs and decodes pending entities", () => {
		const recipe = bindRecipe(entityWatchRecipe, { limit: 2, entityIds: ["entity-1", "entity-2"] });
		const query = recipe.document.queries.entities;
		assert(query);
		assert(query.output.type === "rows");

		expect(query.output.pagination).toEqual({ limit: 2 });
		expect(query.where).toMatchObject({ values: [{ value: "entity-1" }, { value: "entity-2" }] });
		const pending = {
			...item,
			externalId: null,
			providerId: null,
			populatedAt: null,
			entitySchemaPluginId: null,
		};
		expect(
			Result.getOrThrow(recipe.decode(rowsResponse("entities", [pending], pageInfo))),
		).toEqual<unknown>([pending]);
	});

	effectIt.effect("loads every distinct requested entity in bounded batches", () =>
		Effect.gen(function* () {
			const ids = Array.from({ length: 205 }, (_, index) => `entity-${index}`);
			const recorded: string[][] = [];
			const loaded = yield* loadEntityWatches([...ids, ids[0] ?? ""], (entityIds) => {
				recorded.push([...entityIds]);
				const recipe = bindRecipe(entityWatchRecipe, { entityIds });
				expect(recipe.document.queries.entities?.output).toMatchObject({
					pagination: { limit: 100 },
				});
				return Effect.fromResult(
					recipe.decode(
						rowsResponse(
							"entities",
							entityIds.map((id) => ({ ...item, id })),
							{ limit: 100, hasMore: false, nextCursor: null },
						),
					),
				);
			});
			expect(recorded.map((batch) => batch.length)).toEqual([100, 100, 5]);
			expect(loaded.map(({ id }) => id)).toEqual<unknown>(ids);
		}),
	);
});
