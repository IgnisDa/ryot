import { describe, expect } from "bun:test";

import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	defineGraphqlQuery,
	graphqlEnum,
	graphqlField,
	graphqlRequest,
	GraphqlResponseError,
	graphqlVariable,
} from "@ryot-io/plugin-backend-sdk/graphql";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

const Image = Schema.Struct({ url: Schema.NullOr(Schema.String) });

const bookQuery = defineGraphqlQuery({
	name: "Book",
	variables: {
		id: graphqlVariable("Int!", Schema.Int),
		language: Schema.optional(graphqlVariable("String", Schema.String)),
	},
	result: (variable) =>
		Schema.Struct({
			book: graphqlField(
				Schema.NullOr(
					Schema.Struct({
						id: Schema.Int,
						description: graphqlField(Schema.NullOr(Schema.String), {
							arguments: { asHtml: true },
						}),
						tags: graphqlField(Schema.Struct({ genre: Schema.Array(Schema.String) }), {
							scalar: true,
						}),
						images: graphqlField(Schema.Array(Image), {
							arguments: {
								limit: 2,
								order_by: [{ position: graphqlEnum("asc") }],
								where: { kind: { _in: ["a", null] }, language: { _eq: variable("language") } },
							},
						}),
					}),
				),
				{ arguments: { id: variable("id") } },
			),
		}),
});

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

type HttpRequest = Parameters<ScriptHost["httpCall"]>;

const responding =
	(response: { readonly body: unknown; readonly status: number }, requests: HttpRequest[] = []) =>
	(...request: HttpRequest) =>
		Effect.gen(function* () {
			requests.push(request);
			const answer = {
				headers: {},
				status: response.status,
				body: yield* encodeJson(response.body).pipe(Effect.orDie),
			};
			return response.status < 300
				? answer
				: yield* Effect.fail({ data: answer, message: `HTTP ${response.status}` });
		});

const endpoint = {
	label: "Books",
	headers: { Authorization: "key" },
	url: "https://books.example/graphql",
};

describe("defineGraphqlQuery", () => {
	it("derives the selection, arguments and variables from the schemas", () => {
		expect(bookQuery.document).toBe(
			'query Book($id: Int!, $language: String) { book(id: $id) { id description(asHtml: true) tags images(limit: 2, order_by: [{ position: asc }], where: { kind: { _in: ["a", null] }, language: { _eq: $language } }) { url } } }',
		);
	});

	it("rejects results that select a union of objects", () => {
		expect(() =>
			defineGraphqlQuery({
				variables: {},
				name: "Ambiguous",
				result: () =>
					Schema.Struct({
						node: Schema.Union([
							Schema.Struct({ id: Schema.Int }),
							Schema.Struct({ name: Schema.String }),
						]),
					}),
			}),
		).toThrow("A GraphQL field cannot select a union of objects");
	});
});

describe("graphqlRequest", () => {
	it.effect(
		"sends the operation and decodes its data",
		() =>
			Effect.gen(function* () {
				const requests: HttpRequest[] = [];
				const data = {
					book: { id: 1, images: [], description: null, tags: { genre: ["Fantasy"] } },
				};
				const host = { httpCall: responding({ status: 200, body: { data } }, requests) };
				expect(yield* graphqlRequest(host, endpoint, bookQuery, { id: 1 })).toEqual(data);
				const [method, url, options] = requests[0] ?? [];
				expect([method, url, options?.idempotent, options?.headers]).toEqual([
					"POST",
					endpoint.url,
					true,
					{ Authorization: "key", Accept: "application/json", "Content-Type": "application/json" },
				]);
				expect(yield* decodeJson(options?.body)).toEqual({
					variables: { id: 1 },
					operationName: "Book",
					query: bookQuery.document,
				});
			}),
		testTimeout,
	);

	it.effect(
		"fails with the errors the service reports, whatever the status",
		() =>
			Effect.gen(function* () {
				const errors = [{ status: 401, message: "Invalid token" }];
				for (const status of [200, 401]) {
					const host = { httpCall: responding({ status, body: { errors, data: null } }) };
					const error = yield* Effect.flip(graphqlRequest(host, endpoint, bookQuery, { id: 1 }));
					expect(error).toMatchObject({
						status,
						errors,
						_tag: "GraphqlError",
						message: "Books GraphQL error: Invalid token",
					});
				}
			}),
		testTimeout,
	);

	it.effect(
		"keeps the host's message for a failed status without GraphQL errors",
		() =>
			Effect.gen(function* () {
				const host = { httpCall: responding({ status: 403, body: { error: "denied" } }) };
				const error = yield* Effect.flip(graphqlRequest(host, endpoint, bookQuery, { id: 1 }));
				expect(error).toMatchObject({ errors: [], status: 403, message: "HTTP 403" });
			}),
		testTimeout,
	);

	it.effect(
		"rejects data the result schema does not accept",
		() =>
			Effect.gen(function* () {
				const host = {
					httpCall: responding({ status: 200, body: { data: { book: { id: "1" } } } }),
				};
				const error = yield* Effect.flip(graphqlRequest(host, endpoint, bookQuery, { id: 1 }));
				expect(error).toBeInstanceOf(GraphqlResponseError);
				expect(error.message).toStartWith("Books returned an unexpected Book response");
			}),
		testTimeout,
	);

	it.effect(
		"passes through host failures that carry no response",
		() =>
			Effect.gen(function* () {
				const failure = { message: "denied", data: { code: "destination-denied" } };
				const host = { httpCall: () => Effect.fail(failure) };
				expect(yield* Effect.flip(graphqlRequest(host, endpoint, bookQuery, { id: 1 }))).toBe(
					failure,
				);
			}),
		testTimeout,
	);
});
