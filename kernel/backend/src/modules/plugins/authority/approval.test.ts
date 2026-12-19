import { describe, expect, it } from "bun:test";

import type { PluginActivationApproval } from "@ryot-io/contract/modules/plugins/schemas";

import { approvalCovers, needsApproval } from "./approval";

const site = { kind: "site", origin: "https://api.example.test" } as const;
const schedule = { kind: "schedule", description: "Every morning" } as const;
const removed = {
	count: 3,
	type: "entity",
	kind: "property-removed",
	name: { key: "test.book" },
	property: { key: "test.rating" },
} as const;

const approval = (input: Partial<PluginActivationApproval> = {}): PluginActivationApproval => ({
	impact: [removed],
	changes: [site, schedule],
	...input,
});

describe("activation approval", () => {
	it("needs approval only for authority growth or data impact", () => {
		expect(needsApproval({ impact: [], changes: [] })).toBe(false);
		expect(needsApproval({ impact: [], changes: [site] })).toBe(true);
		expect(needsApproval({ changes: [], impact: [removed] })).toBe(true);
	});

	it("covers a review with the approved changes and no more data impact", () => {
		expect(approvalCovers(approval(), { impact: [removed], changes: [schedule, site] })).toBe(true);
		expect(
			approvalCovers(approval(), { changes: [site], impact: [{ ...removed, count: 2 }] }),
		).toBe(true);
	});

	it("does not cover a change or impact the person was not shown", () => {
		expect(
			approvalCovers(approval(), {
				impact: [],
				changes: [{ kind: "site", origin: "https://other.example.test" }],
			}),
		).toBe(false);
		expect(
			approvalCovers(approval(), {
				changes: [],
				impact: [{ ...removed, property: { key: "test.score" } }],
			}),
		).toBe(false);
	});

	it("does not cover an impact whose count grew", () => {
		expect(approvalCovers(approval(), { changes: [], impact: [{ ...removed, count: 4 }] })).toBe(
			false,
		);
	});
});
