import { describe, expect, it } from "bun:test";

import type { AutomationFailureKind } from "@ryot-app/contract/modules/automations/lifecycle";

import { isRetryableAutomationFailure } from "./retry-policy";

describe("automation retries", () => {
	it.each([
		["sandbox-timeout", true],
		["sandbox-infrastructure", true],
		["resource-unavailable", true],
		["invalid-input", false],
		["invalid-output", false],
		["missing-artifact", false],
		["business-failure", false],
		["external-uncertain-outcome", false],
	] satisfies [AutomationFailureKind, boolean][])("classifies %s", (kind, retryable) => {
		expect(isRetryableAutomationFailure(kind, "none")).toBe(retryable);
	});
	it("permits uncertain external retries only with the pinned run-id declaration", () => {
		expect(isRetryableAutomationFailure("external-uncertain-outcome", "run-id")).toBe(true);
	});
});
