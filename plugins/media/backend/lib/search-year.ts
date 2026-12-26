import type {
	ProviderSearchInput,
	ProviderSearchResult,
} from "@ryot-io/plugin-backend-sdk/provider";
import { Effect } from "@ryot-io/plugin-kit/effect";

/** A search whose results may be limited to one release year. */
export type YearSearchInput = ProviderSearchInput & { readonly year: null | number };

const TITLE_AND_YEAR = /^(?<title>.*\S)\s+[([]?(?<year>(?:18|19|20)\d{2})[)\]]?$/;

const wordsOf = (text: string) =>
	text
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean)
		.join(" ");

/**
 * Searches as typed and, when the text ends in a year, also for the best matches of the title within
 * that year. A year can belong to the title itself, so results with all of the text in their title
 * stay first. Only the first page asks twice, and it keeps what was typed when the extra search fails.
 */
export const searchWithYear = <Failure, Requirements>(
	input: ProviderSearchInput,
	search: (input: YearSearchInput) => Effect.Effect<ProviderSearchResult, Failure, Requirements>,
): Effect.Effect<ProviderSearchResult, Failure, Requirements> => {
	const asTyped = search({ ...input, year: null });
	const { year, title } = TITLE_AND_YEAR.exec(input.query.trim())?.groups ?? {};
	if (input.page > 1 || year === undefined || title === undefined) {
		return asTyped;
	}
	const released = search({ ...input, query: title, year: Number(year) }).pipe(
		Effect.map(({ items }) => items),
		Effect.orElseSucceed((): ProviderSearchResult["items"] => []),
	);
	return Effect.all([asTyped, released], { concurrency: 2 }).pipe(
		Effect.map(([typed, releasedItems]) => {
			const items = new Map(
				[
					...typed.items.filter((item) => wordsOf(item.title).includes(wordsOf(input.query))),
					...releasedItems,
					...typed.items,
				].map((item) => [item.externalId, item]),
			);
			return {
				items: [...items.values()],
				details: {
					nextPage: typed.details?.nextPage ?? null,
					totalItems: Math.max(items.size, typed.details?.totalItems ?? 0),
				},
			};
		}),
	);
};
