import type { CoreSandboxHostMethodMap } from "@ryot-io/plugin-backend-sdk/core";
import { graphqlTestResponse } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { hardcoverQueries } from "./hardcover";

/** A test host's plugin configuration with a Hardcover API key. */
export const hardcoverTestConfig: CoreSandboxHostMethodMap["getPluginConfig"] = ({
	required: keys = [],
}) => Effect.succeed(Object.fromEntries(keys.map((key) => [key, "hardcover-key"])));

type Data<Query extends { readonly result: { readonly Type: unknown } }> = Query["result"]["Type"];

export const hardcoverBook = (
	book: Partial<NonNullable<Data<typeof hardcoverQueries.bookDetails>["books_by_pk"]>>,
) =>
	graphqlTestResponse(hardcoverQueries.bookDetails, {
		books_by_pk: {
			id: 1,
			slug: null,
			images: [],
			pages: null,
			image: null,
			title: "Book",
			cached_tags: {},
			book_series: [],
			description: null,
			contributions: [],
			release_date: null,
			release_year: null,
			default_physical_edition: null,
			...book,
		},
	});

export const hardcoverSeries = (
	series: Partial<NonNullable<Data<typeof hardcoverQueries.seriesDetails>["series_by_pk"]>>,
) =>
	graphqlTestResponse(hardcoverQueries.seriesDetails, {
		series_by_pk: {
			name: "Series",
			books_count: 0,
			slug: "series",
			book_series: [],
			description: null,
			...series,
		},
	});

export const hardcoverAuthor = (
	author: Partial<NonNullable<Data<typeof hardcoverQueries.authorDetails>["authors_by_pk"]>>,
) =>
	graphqlTestResponse(hardcoverQueries.authorDetails, {
		authors_by_pk: {
			bio: null,
			links: [],
			slug: null,
			image: null,
			name: "Author",
			born_date: null,
			death_date: null,
			contributions: [],
			alternate_names: [],
			...author,
		},
	});
