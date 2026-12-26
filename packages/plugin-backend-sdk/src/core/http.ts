import { strictStruct } from "@ryot-io/contract/schema/utils";
import { Option, Schema } from "@ryot-io/plugin-kit/effect";

export const httpCallOptionsSchema = strictStruct({
	body: Schema.optional(Schema.String),
	idempotent: Schema.optional(Schema.Boolean),
	allowInsecureConnections: Schema.optional(Schema.Boolean),
	headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export const httpCallResponseSchema = strictStruct({
	body: Schema.String,
	headers: Schema.Record(Schema.String, Schema.String),
	status: Schema.Number.pipe(Schema.check(Schema.isInt())),
});
export const httpCallFailureDetailsSchema = Schema.Union([
	strictStruct({
		body: Schema.String,
		headers: Schema.Record(Schema.String, Schema.String),
		status: Schema.Number.pipe(Schema.check(Schema.isInt())),
	}),
	strictStruct({
		code: Schema.Literals(["destination-denied", "destination-unresolved", "external-uncertain"]),
	}),
	strictStruct({ origin: Schema.String, code: Schema.Literal("origin-not-declared") }),
]);
export const httpCallArgsSchema = Schema.Tuple([
	Schema.String,
	Schema.String,
	Schema.optionalKey(httpCallOptionsSchema),
]);
export const httpCallResultSchema = Schema.Union([
	strictStruct({
		error: Schema.String,
		success: Schema.Literal(false),
		data: Schema.optional(httpCallFailureDetailsSchema),
	}),
	strictStruct({ data: httpCallResponseSchema, success: Schema.Literal(true) }),
]);

const decodeHttpCallFailure = Schema.decodeUnknownOption(
	Schema.Struct({ data: httpCallFailureDetailsSchema }),
);

/** The response of a failed `httpCall`, or undefined when it failed without one. */
export const httpFailureResponse = (error: unknown) => {
	const failure = Option.getOrUndefined(decodeHttpCallFailure(error));
	return failure && "status" in failure.data ? failure.data : undefined;
};
