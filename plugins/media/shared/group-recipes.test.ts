import { describe, expect, it } from "bun:test";

import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";

import { groupFixtureRecipes } from "../tests/client/group/recipes";

const fieldKeys = (fields: readonly object[]) =>
	fields.map((field) => ("key" in field ? field.key : null));

describe("media group recipes", () => {
	it("pages members from the cursor in relationship order, then name, then id", () => {
		const recipe = bindRecipe(groupFixtureRecipes.membersRecipe({ reference: { kind: "self" } }), {
			limit: 20,
			after: "cursor-1",
			groupId: "group-1",
		});
		const members = recipe.document.queries["members"];
		if (members?.output.type !== "rows") {
			throw new Error("Expected a members rows query");
		}

		expect(members.output.pagination).toEqual({ limit: 20, after: "cursor-1" });
		expect(members.output.orderBy).toMatchObject([
			{ direction: "asc", expr: { type: "cast", expr: { path: ["order"] } } },
			{ direction: "asc", expr: { field: "name", tableAlias: "groupFixtureMember" } },
			{ direction: "asc", expr: { field: "id", tableAlias: "groupFixtureMember" } },
		]);
		expect(members.where).toMatchObject({
			predicates: [
				{
					predicates: [
						{ right: { value: "movie", type: "literal" } },
						{
							left: { field: "entitySchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
				{ type: "isNull", expr: { field: "restriction", tableAlias: "groupFixtureMember" } },
				{ right: { type: "literal", value: "group-1" } },
				{
					predicates: [
						{ right: { type: "literal", value: "movie-group-to-movie" } },
						{
							left: { field: "relationshipSchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
			],
		});
		expect(fieldKeys(members.output.fields)).toContain("position");
	});
});
