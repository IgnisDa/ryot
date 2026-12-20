import { describe, expect, it } from "bun:test";

import { formatPropertyIssues } from "./property-validation";

describe("formatPropertyIssues", () => {
	it("joins multiple issues with a semicolon", () => {
		const formatted = formatPropertyIssues([
			{ path: [], message: "first error" },
			{ path: ["meta", "title"], message: "second error" },
		]);
		expect(formatted).toBe("first error; meta.title: second error");
	});
});
