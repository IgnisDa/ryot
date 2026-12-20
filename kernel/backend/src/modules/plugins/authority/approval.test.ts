import { describe, expect, it } from "bun:test";

import type { PluginActivationApproval } from "@ryot-io/contract/modules/plugins/schemas";

import { approvalCovers, needsApproval } from "./approval";

const site = { kind: "site", origin: "https://api.example.test" } as const;
const schedule = { kind: "schedule", description: "Every morning" } as const;
const approved: PluginActivationApproval = { changes: [site, schedule] };

describe("activation approval", () => {
	it("needs approval only for authority growth", () => {
		expect(needsApproval({ changes: [] })).toBe(false);
		expect(needsApproval({ changes: [site] })).toBe(true);
	});

	it("covers any subset of the approved changes in any order", () => {
		expect(approvalCovers(approved, { changes: [schedule, site] })).toBe(true);
		expect(approvalCovers(approved, { changes: [site] })).toBe(true);
	});

	it("refuses changes outside the approved authority", () => {
		expect(
			approvalCovers(approved, {
				changes: [{ kind: "site", origin: "https://other.example.test" }],
			}),
		).toBe(false);
	});
});
