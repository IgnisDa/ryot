import { expect, it } from "bun:test";

import { followsRule } from "./refresh";

it("stops a section when anything the owner approved changed or went away", () => {
	const approved = { "cover:bed": "b", "field:rating": "a", "control:rating": "c" };
	expect(followsRule(approved, approved)).toBe(true);
	expect(followsRule(approved, { ...approved, "cover:plant": "d" })).toBe(true);
	expect(followsRule(approved, { "field:rating": "a" })).toBe(true);
	expect(followsRule(approved, { ...approved, "cover:bed": "changed" })).toBe(false);
	expect(followsRule(approved, { "cover:bed": "b" })).toBe(false);
});
