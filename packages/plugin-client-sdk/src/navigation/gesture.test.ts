import { describe, expect, it } from "bun:test";

import { shouldCommit, shouldEngage } from "./gesture";

describe("shouldEngage", () => {
	it("ignores a drag that is mostly vertical, leaving scrolling alone", () => {
		expect(shouldEngage({ dx: 10, dy: 24 })).toBe(false);
	});

	it("ignores a leftward drag", () => {
		expect(shouldEngage({ dy: 0, dx: -40 })).toBe(false);
	});
});

describe("shouldCommit", () => {
	it("commits a short but fast flick", () => {
		expect(shouldCommit({ dx: 20, vx: 0.6, width: 300 })).toBe(true);
	});
});
