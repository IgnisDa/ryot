import { describe, expect, it } from "bun:test";

import { REMEMBERED_LIST_LIMIT, rememberedSuggestions, rememberValues } from "./remembered-lists";

describe("remembered lists", () => {
	it("appends only values the list lacks ignoring case, until it is full", () => {
		expect(rememberValues(["Steam"], ["steam", "GOG"])).toEqual(["Steam", "GOG"]);
		expect(rememberValues(["Steam"], ["STEAM"])).toBeUndefined();
		const full = Array.from({ length: REMEMBERED_LIST_LIMIT }, (_, index) => `Store ${index}`);
		expect(rememberValues(full, ["GOG"])).toBeUndefined();
		expect(rememberValues(full.slice(1), ["GOG", "Epic"])).toEqual([...full.slice(1), "GOG"]);
	});

	it("suggests the user's list before history and tolerates a malformed list", () => {
		expect(rememberedSuggestions(["PC"], ["pc", "Steam Deck"])).toEqual(["PC", "Steam Deck"]);
		expect(rememberedSuggestions("PC", ["Steam Deck"])).toEqual(["Steam Deck"]);
	});
});
