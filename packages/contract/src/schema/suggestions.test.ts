import { describe, expect, it } from "bun:test";

import { rememberedSuggestions } from "./suggestions";

describe("rememberedSuggestions", () => {
	it("suggests the remembered list before history and tolerates a malformed list", () => {
		expect(rememberedSuggestions(["PC"], ["pc", "Steam Deck"])).toEqual(["PC", "Steam Deck"]);
		expect(rememberedSuggestions("PC", ["Steam Deck"])).toEqual(["Steam Deck"]);
	});
});
