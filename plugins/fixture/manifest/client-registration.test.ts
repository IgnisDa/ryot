import { describe, expect, it } from "bun:test";

import { fixturePlugin } from "./plugin";

describe("fixture client registration", () => {
	it("registers existing demonstrations and the Pokemon entity page as public pages", () => {
		expect(fixturePlugin.client.notFoundPage).toBe("fixture-not-found");
		expect(fixturePlugin.client.entities).toMatchObject({
			"all-field-controls": { createRoute: "/all-field-controls/new" },
			move: { listPresentation: "move-row", gridPresentation: "move-card" },
			pokemon: {
				detailPage: "pokemon-detail",
				listPresentation: "pokemon-row",
				gridPresentation: "pokemon-card",
			},
		});
		expect(fixturePlugin.client.exports).toMatchObject({
			"move-row": { kind: "presentation", entry: "client/entries/move-row.ts" },
			"move-card": { kind: "presentation", entry: "client/entries/move-card.ts" },
			"fixture-not-found": { kind: "page", entry: "client/entries/not-found.tsx" },
			"pokemon-detail": { kind: "page", entry: "client/entries/pokemon-detail.tsx" },
			"pokemon-row": { kind: "presentation", entry: "client/entries/pokemon-row.ts" },
			"fixture-home": { kind: "page", routes: ["/"], entry: "client/entries/home.tsx" },
			"pokemon-card": { kind: "presentation", entry: "client/entries/pokemon-card.ts" },
			"pokemon-picker": { kind: "component", entry: "client/entries/pokemon-picker.tsx" },
			"fixture-details": {
				kind: "page",
				routes: ["/details/$itemId"],
				entry: "client/entries/details.tsx",
			},
			"fixture-full-bleed": {
				kind: "page",
				routes: ["/full-bleed"],
				entry: "client/entries/full-bleed.tsx",
			},
			"all-field-controls-create": {
				kind: "page",
				routes: ["/all-field-controls/new"],
				entry: "client/entries/all-field-controls-create.tsx",
			},
		});
		expect(fixturePlugin.client.exports).not.toHaveProperty("pokemon-grid");
		expect(fixturePlugin.client.exports).not.toHaveProperty("pokemon-list");
	});
});
