import { describe, expect, it } from "bun:test";

import { EntityId } from "@ryot-io/plugin-kit/schema";

import { type LibraryLinks, linkRuns } from "./exercise-library";

const group = (name: string, size: number): LibraryLinks => ({
	targetId: EntityId.make(name),
	relationshipSchemaSlug: "exercise-targets",
	links: Array.from({ length: size }, (_, index) => ({
		properties: {},
		sourceId: EntityId.make(`${name}-${index}`),
	})),
});

describe("exercise library links", () => {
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
