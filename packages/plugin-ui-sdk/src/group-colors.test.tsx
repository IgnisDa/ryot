import { describe, expect, it } from "bun:test";

import { groupColorVariable } from "./group-colors";

describe("group colors", () => {
	it("names the solid and soft palette variables", () => {
		expect(groupColorVariable("teal")).toBe("var(--group-teal)");
		expect(groupColorVariable("teal", { soft: true })).toBe("var(--group-teal-soft)");
	});
});
