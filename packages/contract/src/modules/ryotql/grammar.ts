import { Schema } from "effect";

const JsonPathSegment = Schema.Union([Schema.String, Schema.Finite]);
export const CastTarget = Schema.Literals(["boolean", "date", "json", "number", "text"]);
export const JsonPath = Schema.NonEmptyArray(JsonPathSegment);
export const TransformName = Schema.Literals(["kebabCase", "titleCase"]);
export const DateBucketUnit = Schema.Literals(["hour", "day", "week", "month", "year"]);
