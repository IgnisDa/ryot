import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	defineGraphqlQuery,
	graphqlEnum,
	graphqlField,
	type GraphqlQuery,
	graphqlRequest,
	graphqlVariable,
} from "@ryot-io/plugin-backend-sdk/graphql";
import { type ProviderSearchInput, searchPageDetails } from "@ryot-io/plugin-backend-sdk/provider";
import { stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { MediaSandboxError } from "../failures";

type HardcoverHost = Pick<ScriptHost, "httpCall" | "getPluginConfig">;

const idVariable = graphqlVariable("Int!", Schema.Int);

const Image = Schema.Struct({ url: Schema.NullOr(Schema.String) });

const Named = Schema.Struct({ id: Schema.Int, name: Schema.NullOr(Schema.String) });

const Titled = Schema.Struct({ id: Schema.Int, title: Schema.NullOr(Schema.String) });

const searchQuery = <Document extends Schema.Codec<unknown, unknown>>(
	name: string,
	queryType: string,
	document: Document,
) =>
	defineGraphqlQuery({
		name,
		variables: {
			page: graphqlVariable("Int!", Schema.Int),
			perPage: graphqlVariable("Int!", Schema.Int),
			query: graphqlVariable("String!", Schema.String),
		},
		result: (variable) =>
			Schema.Struct({
				search: graphqlField(
					Schema.NullOr(
						Schema.Struct({
							results: graphqlField(
								Schema.NullOr(
									Schema.Struct({
										found: Schema.Int,
										hits: Schema.Array(Schema.Struct({ document })),
									}),
								),
								{ scalar: true },
							),
						}),
					),
					{
						arguments: {
							query_type: queryType,
							page: variable("page"),
							query: variable("query"),
							per_page: variable("perPage"),
						},
					},
				),
			}),
	});

const SearchImage = Schema.optional(
	Schema.NullOr(Schema.Struct({ url: Schema.optional(Schema.NullOr(Schema.String)) })),
);

export const hardcoverQueries = {
	publisherSearch: searchQuery(
		"HardcoverPublisherSearch",
		"publisher",
		Schema.Struct({ id: Schema.String, name: Schema.String }),
	),
	authorSearch: searchQuery(
		"HardcoverAuthorSearch",
		"author",
		Schema.Struct({ id: Schema.String, image: SearchImage, name: Schema.String }),
	),
	seriesSearch: searchQuery(
		"HardcoverSeriesSearch",
		"series",
		Schema.Struct({
			id: Schema.String,
			image: SearchImage,
			name: Schema.String,
			books_count: Schema.optional(Schema.NullOr(Schema.Int)),
		}),
	),
	bookBySlug: defineGraphqlQuery({
		name: "HardcoverBookBySlug",
		variables: { slug: graphqlVariable("String!", Schema.String) },
		result: (variable) =>
			Schema.Struct({
				books: graphqlField(Schema.Array(Schema.Struct({ id: Schema.Int })), {
					arguments: { where: { slug: { _eq: variable("slug") } } },
				}),
			}),
	}),
	bookSearch: searchQuery(
		"HardcoverBookSearch",
		"book",
		Schema.Struct({
			id: Schema.String,
			image: SearchImage,
			title: Schema.String,
			pages: Schema.optional(Schema.NullOr(Schema.Int)),
			release_year: Schema.optional(Schema.NullOr(Schema.Int)),
			description: Schema.optional(Schema.NullOr(Schema.String)),
			author_names: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
		}),
	),
	bookByIsbn: defineGraphqlQuery({
		name: "HardcoverBookByIsbn",
		variables: { isbn: graphqlVariable("String!", Schema.String) },
		result: (variable) =>
			Schema.Struct({
				editions: graphqlField(Schema.Array(Schema.Struct({ book_id: Schema.Int })), {
					arguments: {
						limit: 1,
						where: {
							_or: [{ isbn_10: { _eq: variable("isbn") } }, { isbn_13: { _eq: variable("isbn") } }],
						},
					},
				}),
			}),
	}),
	publisherDetails: defineGraphqlQuery({
		name: "HardcoverPublisherDetails",
		variables: { id: graphqlVariable("bigint!", Schema.Int) },
		result: (variable) =>
			Schema.Struct({
				publishers_by_pk: graphqlField(
					Schema.NullOr(
						Schema.Struct({
							slug: Schema.String,
							name: Schema.NullOr(Schema.String),
							editions: Schema.Array(Schema.Struct({ book: Titled })),
						}),
					),
					{ arguments: { id: variable("id") } },
				),
			}),
	}),
	seriesDetails: defineGraphqlQuery({
		variables: { id: idVariable },
		name: "HardcoverSeriesDetails",
		result: (variable) =>
			Schema.Struct({
				series_by_pk: graphqlField(
					Schema.NullOr(
						Schema.Struct({
							name: Schema.String,
							slug: Schema.String,
							books_count: Schema.Int,
							description: Schema.NullOr(Schema.String),
							book_series: graphqlField(
								Schema.Array(Schema.Struct({ book: Schema.NullOr(Titled) })),
								{
									arguments: {
										order_by: [{ position: graphqlEnum("asc") }],
										where: {
											book: {
												book_status_id: { _eq: 1 },
												compilation: { _eq: false },
												default_physical_edition: { language_id: { _eq: 1 } },
											},
										},
									},
								},
							),
						}),
					),
					{ arguments: { id: variable("id") } },
				),
			}),
	}),
	authorDetails: defineGraphqlQuery({
		variables: { id: idVariable },
		name: "HardcoverAuthorDetails",
		result: (variable) =>
			Schema.Struct({
				authors_by_pk: graphqlField(
					Schema.NullOr(
						Schema.Struct({
							name: Schema.String,
							image: Schema.NullOr(Image),
							bio: Schema.NullOr(Schema.String),
							slug: Schema.NullOr(Schema.String),
							born_date: Schema.NullOr(Schema.String),
							death_date: Schema.NullOr(Schema.String),
							alternate_names: graphqlField(Schema.Array(Schema.String), { scalar: true }),
							links: graphqlField(
								Schema.Array(Schema.Struct({ url: Schema.optional(Schema.NullOr(Schema.String)) })),
								{ scalar: true },
							),
							contributions: Schema.Array(
								Schema.Struct({
									book: Schema.NullOr(Titled),
									contribution: Schema.NullOr(Schema.String),
								}),
							),
						}),
					),
					{ arguments: { id: variable("id") } },
				),
			}),
	}),
	bookDetails: defineGraphqlQuery({
		name: "HardcoverBookDetails",
		variables: { id: idVariable },
		result: (variable) =>
			Schema.Struct({
				books_by_pk: graphqlField(
					Schema.NullOr(
						Schema.Struct({
							id: Schema.Int,
							image: Schema.NullOr(Image),
							images: Schema.Array(Image),
							pages: Schema.NullOr(Schema.Int),
							slug: Schema.NullOr(Schema.String),
							title: Schema.NullOr(Schema.String),
							release_year: Schema.NullOr(Schema.Int),
							description: Schema.NullOr(Schema.String),
							release_date: Schema.NullOr(Schema.String),
							default_physical_edition: Schema.NullOr(
								Schema.Struct({ publisher: Schema.NullOr(Named) }),
							),
							book_series: Schema.Array(
								Schema.Struct({
									series: Schema.NullOr(Schema.Struct({ id: Schema.Int, name: Schema.String })),
								}),
							),
							cached_tags: graphqlField(
								Schema.Struct({
									Genre: Schema.optional(Schema.Array(Schema.Struct({ tag: Schema.String }))),
								}),
								{ scalar: true },
							),
							contributions: Schema.Array(
								Schema.Struct({
									author_id: Schema.Int,
									contribution: Schema.NullOr(Schema.String),
									author: Schema.NullOr(Schema.Struct({ name: Schema.String })),
								}),
							),
						}),
					),
					{ arguments: { id: variable("id") } },
				),
			}),
	}),
};

const getHardcoverApiKey = (host: HardcoverHost) =>
	host.getPluginConfig({ required: ["hardcoverApiKey"] }).pipe(
		Effect.mapBoth({
			onSuccess: ({ hardcoverApiKey }) => hardcoverApiKey,
			onFailure: (error) => ({
				...error,
				message: error.message || "Could not load Hardcover API key",
			}),
		}),
		Effect.flatMap((value) => {
			const apiKey = stringValue(value);
			if (!apiKey) {
				return Effect.fail(new MediaSandboxError({ message: "hardcoverApiKey is not configured" }));
			}
			return Effect.succeed(apiKey);
		}),
	);

export const hardcoverRequest = <Data, Variables>(
	host: Pick<ScriptHost, "httpCall">,
	apiKey: string,
	query: GraphqlQuery<Data, Variables>,
	variables: Variables,
) =>
	graphqlRequest(
		host,
		{
			label: "Hardcover",
			headers: { Authorization: apiKey },
			url: "https://api.hardcover.app/v1/graphql",
		},
		query,
		variables,
	);

/** Runs `query` with the configured API key. */
export const hardcoverQuery = <Data, Variables>(
	host: HardcoverHost,
	query: GraphqlQuery<Data, Variables>,
	variables: Variables,
) =>
	getHardcoverApiKey(host).pipe(
		Effect.flatMap((apiKey) => hardcoverRequest(host, apiKey, query, variables)),
	);

export const searchHardcover = <Document, Item>(
	host: HardcoverHost,
	input: ProviderSearchInput,
	query: GraphqlQuery<
		{
			readonly search: null | {
				readonly results: null | {
					readonly found: number;
					readonly hits: ReadonlyArray<{ readonly document: Document }>;
				};
			};
		},
		{ readonly page: number; readonly query: string; readonly perPage: number }
	>,
	item: (document: Document) => ReadonlyArray<Item>,
) =>
	hardcoverQuery(host, query, {
		page: input.page,
		query: input.query,
		perPage: input.pageSize,
	}).pipe(
		Effect.map((data) => {
			const results = data.search?.results;
			return {
				details: searchPageDetails(input, results?.found ?? 0),
				items: (results?.hits ?? []).flatMap((hit) => item(hit.document)),
			};
		}),
	);
