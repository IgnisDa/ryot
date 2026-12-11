import { expect, it } from "bun:test";

import { EntityId, RelationshipId } from "@ryot-io/contract/schema/brands";

import { changeSetSummary } from "./summary";

const name = (key: string) => ({ key, namespace: "plugin" });

const names = {
	signalSchemas: [],
	entitySchemas: [{ slug: "book", name: name("book") }],
	relationshipSchemas: [{ slug: "series", name: name("series") }],
	eventSchemas: [
		{ slug: "read", name: name("book-read"), entitySchemaSlug: "book" },
		{ slug: "read", name: name("issue-read"), entitySchemaSlug: "issue" },
	],
};

it("counts each part by the schema it names, events by the entity schema preparation resolved", () => {
	expect(
		changeSetSummary(
			{
				settings: { theme: "dark", layout: "grid" },
				entities: {
					deletes: [
						{ entitySchemaSlug: "book", entityId: EntityId.make("first") },
						{ entitySchemaSlug: "book", entityId: EntityId.make("second") },
					],
				},
				relationships: {
					deletes: [{ relationshipId: RelationshipId.make("link") }],
					upserts: [
						{
							properties: {},
							propertiesMode: "merge",
							source: { kind: "root" },
							target: { kind: "root" },
							relationshipSchemaSlug: "series",
						},
					],
				},
			},
			[
				{ kind: "create", draft: { eventSchemaSlug: "read", entitySchemaSlug: "book" } },
				{ kind: "create", draft: { eventSchemaSlug: "read", entitySchemaSlug: "book" } },
				{ kind: "delete", draft: { eventSchemaSlug: "read", entitySchemaSlug: "issue" } },
			],
			names,
		),
	).toEqual({
		status: "valid",
		counts: [
			{ count: 2, name: { key: "book" }, part: "entities.deletes" },
			{ count: 2, part: "events.creates", name: { key: "book-read" } },
			{ count: 1, part: "events.deletes", name: { key: "issue-read" } },
			{ count: 1, name: { key: "series" }, part: "relationships.upserts" },
			{ count: 1, part: "relationships.deletes" },
			{ count: 2, part: "settings" },
		],
	});
});
