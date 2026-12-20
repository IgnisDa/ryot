import { describe, expect, it } from "bun:test";

import { Result } from "effect";

import { integrationRecipe, integrationsRecipe } from "./integrations";
import { bindRecipe, requireRowsQuery, rowsResponse } from "./test-utils";

const detail = {
	lot: "yank",
	isDisabled: false,
	id: "integration-1",
	maximumProgress: 95,
	minimumProgress: 2.5,
	pluginId: "plugin-a",
	provider: "provider-1",
	webhookToken: "secret",
	name: "Primary integration",
	createdAt: "2026-01-01T01:00:00+02:00",
	updatedAt: "2026-01-02T01:00:00+02:00",
	lastFinishedAt: "2026-01-03T01:00:00+02:00",
	providerSpecifics: { kind: "provider" },
	extraSettings: { disableOnContinuousErrors: true },
};
const pageInfo = { limit: 2, hasMore: false, nextCursor: null };

describe("integration recipes", () => {
	it("filters by provider and explicit enabled state with stable paging", () => {
		const query = requireRowsQuery(
			bindRecipe(integrationsRecipe, {
				limit: 7,
				after: "cursor",
				isDisabled: false,
				provider: "provider-1",
			}).document.queries.integrations,
		);

		expect(query.output.pagination).toEqual({ limit: 7, after: "cursor" });
		expect(query.where).toMatchObject({
			predicates: [
				{ left: { field: "provider" }, right: { value: "provider-1" } },
				{ right: { value: false }, left: { field: "isDisabled" } },
			],
		});
		expect(query.output.orderBy).toEqual([
			{
				direction: "desc",
				expr: { type: "column", field: "createdAt", tableAlias: "integration" },
			},
			{ direction: "desc", expr: { field: "id", type: "column", tableAlias: "integration" } },
		]);
	});

	it("prepares optional by-id detail with cardinality limit two", () => {
		const query = requireRowsQuery(
			bindRecipe(integrationRecipe, { id: "integration-1" }).document.queries.integration,
		);

		expect(query.output.pagination).toEqual({ limit: 2 });
		expect(query.where).toMatchObject({ left: { field: "id" }, right: { value: "integration-1" } });
	});

	it("decodes private settings for an integration detail", () => {
		const recipe = bindRecipe(integrationRecipe, { id: "integration-1" });
		const decoded = Result.getOrThrow(
			recipe.decode(rowsResponse("integration", [detail], pageInfo)),
		);
		expect(decoded).toMatchObject({
			_tag: "Some",
			value: {
				webhookToken: "secret",
				lastFinishedAt: "2026-01-02T23:00:00.000Z",
				providerSpecifics: { kind: "provider" },
			},
		});

		const absent = Result.getOrThrow(recipe.decode(rowsResponse("integration", [], pageInfo)));
		expect(absent._tag).toBe("None");
	});
});
