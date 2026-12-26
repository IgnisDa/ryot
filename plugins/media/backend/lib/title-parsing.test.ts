import { describe, expect, it } from "bun:test";

import { baseTitleOf, episodeInTitle, yearInTitle } from "./title-parsing";

describe("title parsing", () => {
	it("cleans years, file extensions, and quality markers from movie titles", () => {
		expect(baseTitleOf("The Matrix (1999) 1080p.mkv")).toBe("The Matrix");
		expect(yearInTitle("The Matrix (1999) 1080p.mkv")).toBe(1999);
	});

	it("extracts Netflix limited-series episode coordinates", () => {
		const title = "The Queen's Gambit: Limited Series: Exchanges (Episode 2)";

		expect(baseTitleOf(title)).toBe("The Queen's Gambit");
		expect(episodeInTitle(title)).toEqual({ season: 1, episode: 2 });
	});

	it("extracts part and chapter coordinates", () => {
		const title = "Example Show: Part 2: Chapter Three";

		expect(baseTitleOf(title)).toBe("Example Show");
		expect(episodeInTitle(title)).toEqual({ season: 2, episode: 3 });
	});

	it("resolves roman numeral coordinates without relying on newer array methods", () => {
		const title = "Example Show: Season IV: Chapter IX";

		expect(episodeInTitle(title)).toEqual({ season: 4, episode: 9 });
	});
});
