import { describe, expect, it } from "bun:test";

import {
	defineGraphqlQuery,
	graphqlField,
	graphqlVariable,
} from "@ryot-io/plugin-backend-sdk/graphql";
import {
	printGraphqlQuerySchema,
	validateGraphqlQueries,
} from "@ryot-io/plugin-backend-sdk/graphql-schema";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it as effectIt } from "@voila.dev/effect-bun-test";
import { buildSchema, introspectionFromSchema } from "graphql";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const sdl = `
type Query {
  book(id: Int!): Book
  books(where: BookFilter): [Book!]!
}
type Mutation { deleteBook(id: Int!): Book }
input BookFilter { title: TextFilter }
input TextFilter { _eq: String, _ilike: String }
type Book {
  id: Int!
  title: String
  tags: [String]
}
`;

const bookQuery = (
	book: Schema.Codec<unknown, unknown>,
	type = "Int!",
	where: Readonly<Record<string, string>> = { _eq: "Dune" },
) =>
	defineGraphqlQuery({
		name: "Book",
		variables: { id: graphqlVariable(type, Schema.Int) },
		result: (variable) =>
			Schema.Struct({
				book: graphqlField(book, { arguments: { id: variable("id") } }),
				books: graphqlField(Schema.Array(Schema.Struct({ id: Schema.Int })), {
					arguments: { where: { title: where } },
				}),
			}),
	});

const Book = Schema.Struct({
	id: Schema.Int,
	title: Schema.NullOr(Schema.String),
	tags: Schema.NullOr(Schema.Array(Schema.NullOr(Schema.String))),
});

describe("validateGraphqlQueries", () => {
	it("accepts queries that match the schema and its nullability", () => {
		expect(validateGraphqlQueries(sdl, [bookQuery(Schema.NullOr(Book))])).toEqual([]);
	});

	it("reports unknown fields and mismatched variable types", () => {
		expect(
			validateGraphqlQueries(sdl, [
				bookQuery(
					Schema.NullOr(Schema.Struct({ id: Schema.Int, publisher: Schema.String })),
					"String!",
				),
			]),
		).toEqual([
			'Book: Cannot query field "publisher" on type "Book".',
			'Book: Variable "$id" of type "String!" used in position expecting type "Int!".',
		]);
	});

	it("reports input fields the service forbids", () => {
		expect(
			validateGraphqlQueries(sdl, [bookQuery(Schema.NullOr(Book), "Int!", { _ilike: "%Dune%" })], {
				forbiddenInputFields: ["_ilike"],
			}),
		).toEqual(['Book: Input field "_ilike" is not permitted']);
	});

	it("reports result schemas that reject a null the service may answer", () => {
		expect(
			validateGraphqlQueries(sdl, [
				bookQuery(
					Schema.Struct({
						id: Schema.Int,
						title: Schema.String,
						tags: Schema.NullOr(Schema.Array(Schema.String)),
					}),
				),
			]),
		).toEqual([
			"Book: data.book must accept null",
			"Book: data.book.title must accept null",
			"Book: data.book.tags[] must accept null",
		]);
	});
});

describe("printGraphqlQuerySchema", () => {
	effectIt.effect(
		"keeps only the query side, sorted",
		() =>
			Effect.gen(function* () {
				const responseBody = yield* encodeJson({ data: introspectionFromSchema(buildSchema(sdl)) });
				expect(yield* printGraphqlQuerySchema(responseBody)).toBe(
					[
						"type Book {\n  id: Int!\n  tags: [String]\n  title: String\n}",
						"input BookFilter {\n  title: TextFilter\n}",
						"type Query {\n  book(id: Int!): Book\n  books(where: BookFilter): [Book!]!\n}",
						"input TextFilter {\n  _eq: String\n  _ilike: String\n}",
					].join("\n\n"),
				);
			}),
		testTimeout,
	);

	effectIt.effect(
		"prunes unreferenced fields and input fields when queries are supplied",
		() =>
			Effect.gen(function* () {
				const responseBody = yield* encodeJson({ data: introspectionFromSchema(buildSchema(sdl)) });
				const printed = yield* printGraphqlQuerySchema(responseBody, [
					bookQuery(
						Schema.NullOr(Schema.Struct({ id: Schema.Int, title: Schema.NullOr(Schema.String) })),
					),
				]);
				expect(printed).toBe(
					[
						"type Book {\n  id: Int!\n  title: String\n}",
						"input BookFilter {\n  title: TextFilter\n}",
						"type Query {\n  book(id: Int!): Book\n  books(where: BookFilter): [Book!]!\n}",
						"input TextFilter {\n  _eq: String\n}",
					].join("\n\n"),
				);
			}),
		testTimeout,
	);
});
