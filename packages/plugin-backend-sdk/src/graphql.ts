import { Effect, Option, Schema } from "@ryot-io/plugin-kit/effect";

import { httpFailureResponse } from "./core/http";
import type { ScriptHost } from "./core/script-host";
import type { GraphqlQuery } from "./graphql/document";

export {
	graphqlEnum,
	graphqlField,
	graphqlVariable,
	type GraphqlQuery,
	defineGraphqlQuery,
	type GraphqlFieldOptions,
	type GraphqlArgumentValue,
} from "./graphql/document";

/** A GraphQL service; `label` names it in failures. */
export interface GraphqlEndpoint {
	readonly url: string;
	readonly label: string;
	readonly headers?: Readonly<Record<string, string>>;
}

/** A response that is not JSON or whose data the query's result schema rejects. */
export class GraphqlResponseError extends Schema.TaggedError<
	GraphqlResponseError,
	{ readonly brand: unique symbol }
>()("GraphqlResponseError", { message: Schema.String }) {}

export class GraphqlError extends Schema.TaggedError<
	GraphqlError,
	{ readonly brand: unique symbol }
>()("GraphqlError", {
	status: Schema.Int,
	message: Schema.String,
	errors: Schema.Array(Schema.Unknown),
}) {}

const decodeEnvelope = Schema.decodeUnknownOption(
	Schema.fromJsonString(
		Schema.Struct({
			data: Schema.optional(Schema.Unknown),
			errors: Schema.optional(Schema.Array(Schema.Unknown)),
		}),
	),
);

const decodeErrorMessage = Schema.decodeUnknownOption(Schema.Struct({ message: Schema.String }));

const encodeRequestBody = Schema.encodeEffect(
	Schema.fromJsonString(
		Schema.Struct({
			query: Schema.String,
			variables: Schema.Unknown,
			operationName: Schema.String,
		}),
	),
);

const isSuccessStatus = (status: number) => status >= 200 && status < 300;

/**
 * Runs `query` against `endpoint`. It fails with `GraphqlError` when the service reports errors or
 * a failed status, and with `GraphqlResponseError` when the response is unusable.
 */
export const graphqlRequest = <Data, Variables>(
	host: Pick<ScriptHost, "httpCall">,
	endpoint: GraphqlEndpoint,
	query: GraphqlQuery<Data, Variables>,
	variables: Variables,
) =>
	Effect.gen(function* () {
		const body = yield* encodeRequestBody({
			query: query.document,
			operationName: query.name,
			variables: yield* Schema.encodeEffect(query.variables)(variables),
		});
		const { failure, response } = yield* host
			.httpCall("POST", endpoint.url, {
				body,
				idempotent: true,
				headers: {
					...endpoint.headers,
					Accept: "application/json",
					"Content-Type": "application/json",
				},
			})
			.pipe(
				Effect.map((succeeded) => ({ failure: undefined, response: succeeded })),
				Effect.catch((error) => {
					const failed = httpFailureResponse(error);
					return failed
						? Effect.succeed({ response: failed, failure: error.message })
						: Effect.fail(error);
				}),
			);
		const fail = (message: string, errors: ReadonlyArray<unknown> = []) =>
			Effect.fail(new GraphqlError({ errors, message, status: response.status }));
		const envelope = Option.getOrUndefined(decodeEnvelope(response.body));
		const [firstError] = envelope?.errors ?? [];
		if (envelope?.errors && firstError !== undefined) {
			const reported = Option.getOrUndefined(decodeErrorMessage(firstError))?.message;
			return yield* fail(
				`${endpoint.label} GraphQL error: ${reported ?? "unknown error"}`,
				envelope.errors,
			);
		}
		if (failure !== undefined || !isSuccessStatus(response.status)) {
			return yield* fail(
				failure?.trim()
					? failure
					: `${endpoint.label} request failed with status ${response.status}`,
			);
		}
		if (!envelope) {
			return yield* new GraphqlResponseError({
				message: `${endpoint.label} returned invalid JSON`,
			});
		}
		return yield* Schema.decodeUnknownEffect(query.result)(envelope.data).pipe(
			Effect.mapError(
				(issue) =>
					new GraphqlResponseError({
						message: `${endpoint.label} returned an unexpected ${query.name} response: ${issue.message}`,
					}),
			),
		);
	});
