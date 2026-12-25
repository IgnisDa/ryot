import { describe, expect, it } from "bun:test";

import { EntityId } from "@ryot-io/plugin-kit/schema";

import { type LibraryLinks, linkRuns, withOtherLinks } from "./exercise-library";

const group = (name: string, size: number): LibraryLinks => ({
	targetId: EntityId.make(name),
	relationshipSchemaSlug: "exercise-targets",
	links: Array.from({ length: size }, (_, index) => ({
		properties: {},
		sourceId: EntityId.make(`${name}-${index}`),
	})),
});

describe("exercise library links", () => {
	it("keeps the links of exercises outside the library and drops ones the library no longer has", () => {
		const chest = group("chest", 1);
		const link = {
			role: "primary",
			targetId: chest.targetId,
			sourceId: EntityId.make("other"),
			relationshipSchemaSlug: "exercise-targets",
		};
		const listed = EntityId.make("chest-0");
		const moved = EntityId.make("moved");
		expect(
			withOtherLinks(
				[chest, { ...chest, links: [], relationshipSchemaSlug: "exercise-uses-equipment" }],
				[link, { ...link, sourceId: moved }, { ...link, sourceId: listed }],
				new Set([moved, listed]),
			).map(({ links }) => links),
		).toEqual([
			[
				{ properties: {}, sourceId: listed },
				{ sourceId: link.sourceId, properties: { role: "primary" } },
			],
			[],
		]);
	});

	it("never splits a muscle's links, whose write replaces every one it has", () => {
		const runs = linkRuns(
			[group("chest", 3), group("lats", 2), group("neck", 0), group("quads", 4)],
			5,
		);
		expect(runs.map((run) => run.map(({ targetId }) => targetId))).toEqual([
			[EntityId.make("chest"), EntityId.make("lats"), EntityId.make("neck")],
			[EntityId.make("quads")],
		]);
	});
});
