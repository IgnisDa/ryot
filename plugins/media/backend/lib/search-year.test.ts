import { describe, expect, it } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";

import { searchWithYear, type YearSearchInput } from "./search-year";

const searched = (
	query: string,
	titles: (input: YearSearchInput) => "unavailable" | readonly string[],
	page = 1,
) => {
	const asked: [string, null | number][] = [];
	return searchWithYear({ page, query, pageSize: 20, restricted: false }, (input) => {
		asked.push([input.query, input.year]);
		const found = titles(input);
		if (found === "unavailable") {
			return Effect.fail("unavailable");
		}
		return Effect.succeed({
			items: found.map((title) => ({ title, externalId: title })),
			details: { totalItems: 1, nextPage: input.year === null ? page + 1 : null },
		});
	}).pipe(
		Effect.map((result) => ({ asked, result, titles: result.items.map(({ title }) => title) })),
	);
};

describe("searchWithYear", () => {
	it("puts the titles released that year before the ones the whole text found", () =>
		Effect.runPromise(
			Effect.gen(function* () {
				const { asked, titles, result } = yield* searched("Klaus (2019)", ({ year }) =>
					year === null ? ["Klaus Live 2019"] : ["Klaus", "Klaus Live 2019"],
				);
				expect(asked).toEqual([
					["Klaus (2019)", null],
					["Klaus", 2019],
				]);
				expect(titles).toEqual(["Klaus", "Klaus Live 2019"]);
				expect(result.details?.nextPage).toBe(2);
			}),
		));

	it("keeps a title that carries the year itself first", () =>
		Effect.runPromise(
			Effect.gen(function* () {
				const { titles } = yield* searched("Blade Runner 2049", ({ year }) =>
					year === null
						? ["Making of Blade Runner", "Blade Runner: 2049"]
						: ["Blade Runner fan film"],
				);
				expect(titles).toEqual([
					"Blade Runner: 2049",
					"Blade Runner fan film",
					"Making of Blade Runner",
				]);
			}),
		));

	it("keeps what the whole text found when the search within the year fails", () =>
		Effect.runPromise(
			Effect.gen(function* () {
				const { titles } = yield* searched("Klaus (2019)", ({ year }) =>
					year === null ? ["Klaus Live 2019"] : "unavailable",
				);
				expect(titles).toEqual(["Klaus Live 2019"]);
			}),
		));

	it("searches within the year only for the first page", () =>
		Effect.runPromise(
			Effect.gen(function* () {
				const { asked } = yield* searched("Klaus (2019)", () => [], 2);
				expect(asked).toEqual([["Klaus (2019)", null]]);
			}),
		));

	it("searches once for a title that is only a year", () =>
		Effect.runPromise(
			Effect.gen(function* () {
				const { asked } = yield* searched("1917", () => []);
				expect(asked).toEqual([["1917", null]]);
			}),
		));
});
