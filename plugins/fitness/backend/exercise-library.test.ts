import { describe, expect, it } from "bun:test";

import { existingEntity } from "@ryot-io/plugin-backend-sdk/core";
import { EntityId } from "@ryot-io/plugin-kit/schema";

import { libraryLinkChanges } from "./exercise-library";
import { exerciseLinks } from "./providers/exercise/free-exercise-db/shared";

describe("exercise library links", () => {
	it("replaces only the links of library exercises, clearing ones the library no longer has", () => {
		const press = EntityId.make("press");
		const chest = EntityId.make("chest");
		const groups = exerciseLinks(
			[
				{
					searchText: "",
					name: "Bench Press",
					externalId: "press",
					equipment: "unknown",
					primaryMuscles: ["chest"],
					secondaryMuscles: ["neck"],
					properties: {
						images: [],
						force: null,
						mechanic: null,
						instructions: [],
						level: "beginner",
						kind: "reps_and_weight",
					},
				},
			],
			{
				equipment: new Map(),
				targets: new Map([["chest", chest]]),
				exercises: new Map([["press", press]]),
			},
		);
		const selector = {
			type: "anchored",
			direction: "outgoing",
			anchor: existingEntity(press),
		} as const;

		expect(libraryLinkChanges(groups).globalRelationships).toEqual([
			{
				selector,
				relationshipSchemaSlug: "exercise-targets",
				relationships: [
					{
						source: selector.anchor,
						target: existingEntity(chest),
						properties: { role: "primary" },
					},
				],
			},
			{ selector, relationships: [], relationshipSchemaSlug: "exercise-uses-equipment" },
		]);
	});
});
