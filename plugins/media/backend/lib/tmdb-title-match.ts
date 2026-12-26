import type { ExecutionMetadata } from "@ryot-io/plugin-backend-sdk/core";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { search as searchMovies } from "../providers/movie/tmdb/shared";
import { search as searchShows } from "../providers/show/tmdb/shared";
import { bestTitleMatch, type TitleCandidate } from "./title-matching";
import { baseTitleOf } from "./title-parsing";

const searches = [
	{ search: searchMovies, entitySchemaSlug: "movie", providerSlug: "movie.tmdb" },
	{ search: searchShows, entitySchemaSlug: "show", providerSlug: "show.tmdb" },
] as const;

/** The TMDB movie or show a title written by another service means. */
export const matchTmdbTitle = Effect.fnUntraced(function* (
	input: { title: string; entitySchemaSlug?: "show" | "movie" | undefined },
	host: Parameters<typeof searchShows>[1],
	execution: ExecutionMetadata,
) {
	const query = baseTitleOf(input.title);
	if (query === "") {
		return undefined;
	}
	const results = yield* Effect.forEach(
		searches.filter(
			({ entitySchemaSlug }) =>
				input.entitySchemaSlug === undefined || input.entitySchemaSlug === entitySchemaSlug,
		),
		({ search, providerSlug, entitySchemaSlug }) =>
			search({ query, page: 1, pageSize: 20, restricted: false }, host, execution).pipe(
				Effect.map(({ items }) =>
					items.map((item): TitleCandidate => ({
						providerSlug,
						entitySchemaSlug,
						title: item.title,
						externalId: item.externalId,
						publishYear:
							item.metadata?.find((value): value is number => typeof value === "number") ?? null,
					})),
				),
			),
		{ concurrency: 2 },
	);
	return bestTitleMatch({ title: input.title, results: results.flat() });
});
