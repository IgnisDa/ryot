import { describe, expect, it } from "bun:test";

import { rememberedSuggestions, rememberValues } from "./suggestions";

describe("rememberValues", () => {
	it("appends only values the list lacks ignoring case", () => {
		expect(rememberValues(["Steam"], ["steam", "GOG"])).toEqual(["Steam", "GOG"]);
		expect(rememberValues(["Steam"], ["STEAM"])).toBeUndefined();
	});
});

describe("rememberedSuggestions", () => {
	it("suggests the remembered list before history and tolerates a malformed list", () => {
		expect(rememberedSuggestions(["PC"], ["pc", "Steam Deck"])).toEqual(["PC", "Steam Deck"]);
		expect(rememberedSuggestions("PC", ["Steam Deck"])).toEqual(["Steam Deck"]);
	});
});
