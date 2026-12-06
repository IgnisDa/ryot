import { Effect, Option, Schema } from "effect";

import { utf8ByteLength } from "./bytes";

const stringifyJson = Option.liftThrowable((value: unknown): unknown =>
	Reflect.apply(JSON.stringify, JSON, [value]),
);

/**
 * Deterministic JSON serialization: object keys are always sorted so that
 * semantically-equal values produce byte-identical strings for hashing and keys.
 */
export const stableStringify = (value: unknown): string => {
	if (value === undefined) {
		return "null";
	}
	if (Array.isArray(value)) {
		return `[${value.map((item) => stableStringify(item)).join(",")}]`;
	}
	if (value !== null && typeof value === "object") {
		return `{${Object.keys(value)
			.sort()
			.map((key) => `${JSON.stringify(key)}:${stableStringify(Reflect.get(value, key))}`)
			.join(",")}}`;
	}
	return JSON.stringify(value);
};

export const encodeJsonString = (value: string): string => JSON.stringify(value);

const definedEntries = (value: object) =>
	Object.entries(value).filter(([, entry]) => entry !== undefined);

/** Object properties holding `undefined` count as absent, as they are once persisted as JSON. */
export const jsonValueEquals = (left: unknown, right: unknown): boolean => {
	if (left === right) {
		return true;
	}
	if (left === null || right === null || typeof left !== "object" || typeof right !== "object") {
		return false;
	}
	if (Array.isArray(left) || Array.isArray(right)) {
		return (
			Array.isArray(left) &&
			Array.isArray(right) &&
			left.length === right.length &&
			left.every((value, index) => jsonValueEquals(value, right[index]))
		);
	}
	const leftEntries = definedEntries(left);
	const rightEntries = definedEntries(right);
	return (
		leftEntries.length === rightEntries.length &&
		leftEntries.every(
			([key, value]) =>
				Object.hasOwn(right, key) && jsonValueEquals(value, Reflect.get(right, key)),
		)
	);
};

export const jsonByteLength = (value: unknown) =>
	Option.match(stringifyJson(value), {
		onNone: () => null,
		onSome: (serialized) => (typeof serialized === "string" ? utf8ByteLength(serialized) : null),
	});

/** A value with no JSON text exceeds every limit. */
export const exceedsJsonBytes = (value: unknown, limit: number) =>
	(jsonByteLength(value) ?? Number.POSITIVE_INFINITY) > limit;

export const encodeUnknownJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export const encodeJsonOrDie = (value: unknown) => encodeUnknownJson(value).pipe(Effect.orDie);
