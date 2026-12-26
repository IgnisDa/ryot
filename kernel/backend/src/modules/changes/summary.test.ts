import { expect, it } from "bun:test";

import { EntityId, RelationshipId } from "@ryot-io/contract/schema/brands";

import { changeSetSummary } from "./summary";

const name = (key: string) => ({ key, namespace: "plugin" });

const names = {
	signalSchemas: [],
	entitySchemas: [{ slug: "bed", name: name("bed") }],
	relationshipSchemas: [{ slug: "border", name: name("border") }],
	eventSchemas: [
		{ slug: "dug", name: name("bed-dug"), entitySchemaSlug: "bed" },
		{ slug: "dug", name: name("plant-dug"), entitySchemaSlug: "plant" },
	],
};

it("counts each part by the schema it names, events by the entity schema preparation resolved", () => {
	expect(
		changeSetSummary(
			{
				settings: { theme: "dark", layout: "grid" },
				entities: {
					deletes: [
						{ entitySchemaSlug: "bed", entityId: EntityId.make("first") },
						{ entitySchemaSlug: "bed", entityId: EntityId.make("second") },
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
							relationshipSchemaSlug: "border",
						},
					],
				},
			},
			[
				{ kind: "create", draft: { eventSchemaSlug: "dug", entitySchemaSlug: "bed" } },
				{ kind: "create", draft: { eventSchemaSlug: "dug", entitySchemaSlug: "bed" } },
				{ kind: "delete", draft: { eventSchemaSlug: "dug", entitySchemaSlug: "plant" } },
			],
			names,
		),
	).toEqual({
		status: "valid",
		counts: [
			{ count: 2, name: { key: "bed" }, part: "entities.deletes" },
			{ count: 2, part: "events.creates", name: { key: "bed-dug" } },
			{ count: 1, part: "events.deletes", name: { key: "plant-dug" } },
			{ count: 1, name: { key: "border" }, part: "relationships.upserts" },
			{ count: 1, part: "relationships.deletes" },
			{ count: 2, part: "settings" },
		],
	});
});
