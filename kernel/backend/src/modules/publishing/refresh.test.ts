import { expect, it } from "bun:test";

import { followsRule } from "./refresh";

it("stops a section when anything the owner approved changed or went away", () => {
	const approved = { "cover:book": "b", "field:rating": "a", "control:rating": "c" };
	expect(followsRule(approved, approved)).toBe(true);
	expect(followsRule(approved, { ...approved, "cover:movie": "d" })).toBe(true);
	expect(followsRule(approved, { "field:rating": "a" })).toBe(true);
	expect(followsRule(approved, { ...approved, "cover:book": "changed" })).toBe(false);
	expect(followsRule(approved, { "cover:book": "b" })).toBe(false);
});
