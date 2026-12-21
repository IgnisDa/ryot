import { describe, expect, it } from "bun:test";

import { isTerminalRunStatus } from "./run-status";

describe("run status presentation", () => {
	it("treats only finished runs as terminal", () => {
		expect(
			(["pending", "blocked", "running", "cancelling"] as const).map(isTerminalRunStatus),
		).toEqual([false, false, false, false]);
		expect(
			(["completed", "failed", "cancelled", "expired"] as const).map(isTerminalRunStatus),
		).toEqual([true, true, true, true]);
	});
});
