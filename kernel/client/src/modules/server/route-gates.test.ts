import { describe, expect, it } from "bun:test";

import { assert } from "@ryot-io/testing/assert";

import { parseServerSelection } from "#/api/origin";
import { sanitizeRedirect } from "#/modules/server/redirect";
import {
	decideOnboardingCompletion,
	decideOnboardingGate,
	decideRootGate,
} from "#/modules/server/route-gates";

describe("redirect sanitization", () => {
	it.each([
		"/",
		"/library",
		"/authentication",
		"/onboarding-notes",
		"/library/123?tab=history#details",
	])("preserves local destination %s", (value) => expect(sanitizeRedirect(value)).toBe(value));

	it.each([
		undefined,
		"library",
		"../library",
		"https://evil.example",
		"//evil.example",
		"/\\evil.example",
		"/%2F%2Fevil.example",
		"javascript:alert(1)",
		"/auth",
		"/AUTH",
		"/Auth/reset",
		"/%61uth/reset",
		"/onboarding",
		"/ONBOARDING",
		"/onboarding/connect",
		"/update-required",
		"/%E0%A4%A",
	])("rejects unsafe destination %s", (value) => {
		expect(sanitizeRedirect(value)).toBeUndefined();
	});
});

describe("route gates", () => {
	const result = parseServerSelection("https://example.com");
	assert(result.ok);

	it("always routes web to auth and keeps native onboarding", () => {
		expect(decideRootGate(false, null)).toEqual({ to: "/auth", action: "redirect" });
		expect(decideRootGate(true, null)).toEqual({ to: "/onboarding", action: "redirect" });
		expect(decideRootGate(true, result.origin)).toEqual({ to: "/auth", action: "redirect" });
	});

	it("keeps safe intent while onboarding and uses it after connection", () => {
		expect(decideOnboardingGate(true, null, "/library?tab=history")).toEqual({
			action: "stay",
			redirectTo: "/library?tab=history",
		});
		expect(decideOnboardingGate(true, result.origin, "/library?tab=history")).toEqual({
			to: "/auth",
			action: "start-oauth",
			redirectTo: "/library?tab=history",
		});
	});

	it.each([
		"/instance-admin",
		"/instance-admin/users",
		"/instance-admin/migration-report?from=setup",
	])("enters a safe Instance Admin destination directly after connection: %s", (destination) => {
		expect(decideOnboardingCompletion(destination)).toEqual({
			to: destination,
			action: "enter-instance-admin",
		});
	});

	it.each([
		"/instance-admin-other",
		"/instance-admin/../library",
		"/library",
		"https://evil.example",
	])("keeps OAuth for non-Instance Admin destination %s", (destination) => {
		expect(decideOnboardingCompletion(destination)).toEqual({
			to: "/auth",
			action: "start-oauth",
			redirectTo: destination === "https://evil.example" ? undefined : destination,
		});
	});

	it("makes onboarding unreachable on web", () => {
		expect(decideOnboardingGate(false, null, "/library")).toEqual({
			to: "/auth",
			action: "start-oauth",
			redirectTo: "/library",
		});
	});

	it("falls back safely for unsafe intent", () => {
		expect(decideOnboardingGate(true, null, "https://evil.example")).toEqual({
			action: "stay",
			redirectTo: undefined,
		});
		expect(decideOnboardingGate(true, result.origin, "/auth/reset")).toEqual({
			to: "/auth",
			action: "start-oauth",
			redirectTo: undefined,
		});
	});
});
