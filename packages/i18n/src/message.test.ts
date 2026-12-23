import { describe, expect, it } from "bun:test";

import { Result, Schema } from "effect";

import {
	isCalendarDate,
	LocalMessage,
	MAX_MESSAGE_ARGUMENTS,
	MAX_MESSAGE_NESTING_DEPTH,
	Message,
	stampNamespace,
	stampTrustedNamespace,
	TrustedLocalMessage,
} from "./message";

const decodeMessage = Schema.decodeUnknownResult(Message);

const nest = (levels: number, leaf: object, wrap: (inner: object) => object) => {
	let value = leaf;
	for (let level = 0; level < levels; level += 1) {
		value = wrap(value);
	}
	return value;
};

const nestedMessage = (inner: object) => ({
	params: { inner },
	key: "item.nested",
	namespace: "kernel",
});

const nestedLocal = (inner: object) => ({ params: { inner }, key: "item.nested" });

const numberParams = (count: number) =>
	Object.fromEntries(Array.from({ length: count }, (_, index) => [`p${index}`, index]));

describe("message model", () => {
	it("rejects messages nested past the render depth and too many parameters", () => {
		const leaf = { key: "item.leaf", namespace: "kernel" };
		expect(
			Result.isSuccess(decodeMessage(nest(MAX_MESSAGE_NESTING_DEPTH, leaf, nestedMessage))),
		).toBe(true);
		expect(
			Result.isFailure(decodeMessage(nest(MAX_MESSAGE_NESTING_DEPTH + 1, leaf, nestedMessage))),
		).toBe(true);
		const decodeLocal = Schema.decodeUnknownResult(LocalMessage);
		expect(
			Result.isSuccess(
				decodeLocal(nest(MAX_MESSAGE_NESTING_DEPTH, { key: "item.leaf" }, nestedLocal)),
			),
		).toBe(true);
		expect(
			Result.isFailure(
				decodeLocal(nest(MAX_MESSAGE_NESTING_DEPTH + 1, { key: "item.leaf" }, nestedLocal)),
			),
		).toBe(true);
		expect(
			Result.isSuccess(decodeMessage({ ...leaf, params: numberParams(MAX_MESSAGE_ARGUMENTS) })),
		).toBe(true);
		expect(
			Result.isFailure(decodeMessage({ ...leaf, params: numberParams(MAX_MESSAGE_ARGUMENTS + 1) })),
		).toBe(true);
	});

	it("keeps already stamped nested messages only on the trusted path", () => {
		const input = {
			key: "notification.disabled",
			params: {
				detail: { key: "detail.reason" },
				provider: { namespace: "journal", key: "provider.name" },
			},
		};
		const trusted = Result.getOrThrow(Schema.decodeResult(TrustedLocalMessage)(input));
		expect(stampTrustedNamespace("kernel", trusted)).toEqual({
			namespace: "kernel",
			key: "notification.disabled",
			params: {
				detail: { namespace: "kernel", key: "detail.reason" },
				provider: { namespace: "journal", key: "provider.name" },
			},
		});
		const local = Result.getOrThrow(Schema.decodeResult(LocalMessage)(input));
		expect(stampNamespace("tasks", local).params?.["provider"]).toEqual({
			namespace: "tasks",
			key: "provider.name",
		});
	});
});

it.each([
	["2026-02-28", true],
	["2026-02-30", false],
	["2026-13-01", false],
	["1969", false],
])("tells whether %s is a day of the calendar", (value, expected) => {
	expect(isCalendarDate(value)).toBe(expected);
});
