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
  bed(id: Int!): Bed
  beds(where: BedFilter): [Bed!]!
}
type Mutation { deleteBed(id: Int!): Bed }
input BedFilter { title: TextFilter }
input TextFilter { _eq: String, _ilike: String }
type Bed {
  id: Int!
  title: String
  tags: [String]
}
`;

const bedQuery = (
	bed: Schema.Codec<unknown, unknown>,
	type = "Int!",
	where: Readonly<Record<string, string>> = { _eq: "Fern" },
) =>
	defineGraphqlQuery({
		name: "Bed",
		variables: { id: graphqlVariable(type, Schema.Int) },
		result: (variable) =>
			Schema.Struct({
				bed: graphqlField(bed, { arguments: { id: variable("id") } }),
				beds: graphqlField(Schema.Array(Schema.Struct({ id: Schema.Int })), {
					arguments: { where: { title: where } },
				}),
			}),
	});

const Bed = Schema.Struct({
	id: Schema.Int,
	title: Schema.NullOr(Schema.String),
	tags: Schema.NullOr(Schema.Array(Schema.NullOr(Schema.String))),
});

describe("validateGraphqlQueries", () => {
	it("reports input fields the service forbids", () => {
		expect(
			validateGraphqlQueries(sdl, [bedQuery(Schema.NullOr(Bed), "Int!", { _ilike: "%Fern%" })], {
				forbiddenInputFields: ["_ilike"],
			}),
		).toEqual(['Bed: Input field "_ilike" is not permitted']);
	});

	it("reports result schemas that reject a null the service may answer", () => {
		expect(
			validateGraphqlQueries(sdl, [
				bedQuery(
					Schema.Struct({
						id: Schema.Int,
						title: Schema.String,
						tags: Schema.NullOr(Schema.Array(Schema.String)),
					}),
				),
			]),
		).toEqual([
			"Bed: data.bed must accept null",
			"Bed: data.bed.title must accept null",
			"Bed: data.bed.tags[] must accept null",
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
						"type Bed {\n  id: Int!\n  tags: [String]\n  title: String\n}",
						"input BedFilter {\n  title: TextFilter\n}",
						"type Query {\n  bed(id: Int!): Bed\n  beds(where: BedFilter): [Bed!]!\n}",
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
					bedQuery(
						Schema.NullOr(Schema.Struct({ id: Schema.Int, title: Schema.NullOr(Schema.String) })),
					),
				]);
				expect(printed).toBe(
					[
						"type Bed {\n  id: Int!\n  title: String\n}",
						"input BedFilter {\n  title: TextFilter\n}",
						"type Query {\n  bed(id: Int!): Bed\n  beds(where: BedFilter): [Bed!]!\n}",
						"input TextFilter {\n  _eq: String\n}",
					].join("\n\n"),
				);
			}),
		testTimeout,
	);
});
