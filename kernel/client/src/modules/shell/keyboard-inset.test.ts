import { describe, expect, it } from "bun:test";

import { keyboardInset } from "#/modules/shell/keyboard-inset";

describe("keyboard inset", () => {
	it("measures the covered height and ignores a pinch zoom", () => {
		expect(keyboardInset(695, { scale: 1, height: 365 })).toBe(330);
		expect(keyboardInset(695, { scale: 2, height: 347.5 })).toBe(0);
		expect(keyboardInset(695, { scale: 1, height: 695.4 })).toBe(0);
	});
});
