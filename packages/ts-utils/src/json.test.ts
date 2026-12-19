import { describe, expect, it } from "bun:test";

import { jsonValueEquals } from "./json";

describe("jsonValueEquals", () => {
	it("ignores object key order", () => {
		expect(
			jsonValueEquals(JSON.parse('{"b":{"d":3,"c":2},"a":1}'), { a: 1, b: { c: 2, d: 3 } }),
		).toBe(true);
	});

	it("treats undefined-valued properties as absent at any depth", () => {
		expect(jsonValueEquals({ a: undefined }, {})).toBe(true);
		expect(jsonValueEquals({ a: { b: 1, c: undefined } }, { a: { b: 1 } })).toBe(true);
	});

	it("distinguishes null from undefined and from absent properties", () => {
		expect(jsonValueEquals(null, undefined)).toBe(false);
		expect(jsonValueEquals({ a: null }, { a: undefined })).toBe(false);
		expect(jsonValueEquals({ a: null }, {})).toBe(false);
	});

	it("compares arrays by order and length", () => {
		expect(jsonValueEquals([1, 2], [2, 1])).toBe(false);
		expect(jsonValueEquals([1], [1, 1])).toBe(false);
		expect(jsonValueEquals([], {})).toBe(false);
	});
});
