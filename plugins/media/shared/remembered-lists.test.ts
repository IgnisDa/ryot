import { describe, expect, it } from "bun:test";

import { rememberedDetailSuggestions } from "./remembered-lists";

describe("rememberedDetailSuggestions", () => {
	it("offers catalog values, then the remembered list, then history, ignoring case", () => {
		expect(
			rememberedDetailSuggestions({
				catalog: ["PC"],
				remembered: ["pc", "Steam Deck"],
				history: ["steam deck", "Switch"],
			}),
		).toEqual(["PC", "Steam Deck", "Switch"]);
	});

	it("tolerates a malformed remembered list", () => {
		expect(rememberedDetailSuggestions({ remembered: "PC", history: ["Switch"] })).toEqual([
			"Switch",
		]);
	});
});
