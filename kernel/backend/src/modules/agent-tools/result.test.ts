import { describe, expect, test } from "bun:test";

import { truncateJsonResult } from "#platform/tool-result";

describe("agent tool result budgets", () => {
	test("bounds the serialized UTF-8 envelope without splitting multibyte characters", () => {
		const value = { text: '界🙂"\\\n'.repeat(100) };
		for (const budget of [64, 65, 80, 127, 256]) {
			const result = truncateJsonResult(value, budget);
			expect(new TextEncoder().encode(JSON.stringify(result)).length).toBeLessThanOrEqual(budget);
			expect(result.truncated).toBe(true);
			if (result.truncated === true) {
				expect(JSON.stringify(value).startsWith(result.jsonPrefix)).toBe(true);
				expect(result.jsonPrefix.isWellFormed()).toBe(true);
				expect(result.jsonPrefix.length).toBeGreaterThan(0);
			}
		}
	});
});
