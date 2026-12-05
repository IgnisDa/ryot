import { JsonValue } from "@ryot-app/contract/schema/json";
import { strictStruct } from "@ryot-app/contract/schema/utils";
import { Schema } from "@ryot-app/plugin-kit/effect";
import { isObjectRecord, isUnknownArray } from "@ryot-app/ts-utils/predicates";

export const asRecord = (value: unknown) => (isObjectRecord(value) ? value : null);

export const asArray = (value: unknown) => (isUnknownArray(value) ? value : []);

export const sandboxHostErrorSchema = strictStruct({
	message: Schema.String,
	data: Schema.optional(JsonValue),
});
export type SandboxHostError = Schema.Schema.Type<typeof sandboxHostErrorSchema>;

const hostFailureSchema = strictStruct({
	error: Schema.String,
	success: Schema.Literal(false),
	data: Schema.optional(JsonValue),
});
export type SandboxHostFailure = Schema.Schema.Type<typeof hostFailureSchema>;

export const hostFailure = (error: string, data?: JsonValue) => ({
	error,
	success: false as const,
	...(data === undefined ? {} : { data }),
});

export const hostSuccess = <Data>(data: Data) => ({ data, success: true as const });

export const hostResultSchema = <Data extends Schema.Constraint>(data: Data) =>
	Schema.Union([hostFailureSchema, strictStruct({ data, success: Schema.Literal(true) })]);
