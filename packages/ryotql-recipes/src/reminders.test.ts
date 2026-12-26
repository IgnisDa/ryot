import { expect, it } from "bun:test";

import { EntityId } from "@ryot-io/contract/schema/brands";
import { assert } from "@ryot-io/testing/assert";

import { remindersRecipe } from "./reminders";
import { bindRecipe } from "./test-utils";

it("uses stable schedule ordering, cursor pagination and explicit entity scope", () => {
	const recipe = bindRecipe(remindersRecipe, {
		limit: 3,
		after: "cursor",
		states: ["scheduled", "processing"],
		entityId: EntityId.make("entity-1"),
	});
	const query = recipe.document.queries.reminders;
	assert(query?.output.type === "rows");
	expect(query.output.pagination).toEqual({ limit: 3, after: "cursor" });
	expect(query.output.orderBy).toMatchObject([
		{ direction: "asc", expr: { field: "dueAt" } },
		{ direction: "asc", expr: { field: "createdAt" } },
		{ direction: "asc", expr: { field: "id" } },
	]);
	expect(JSON.stringify(query.where)).toContain("parentEntityId");
	expect(JSON.stringify(query.where)).toContain("removedAt");
	expect(JSON.stringify(query.where)).not.toContain("replacementId");
});
