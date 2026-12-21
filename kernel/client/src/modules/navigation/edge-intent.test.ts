import { describe, expect, it } from "bun:test";

import { hasNavigationChrome, resolveEdge } from "#/modules/navigation/edge-intent";

const resolve = (input: Partial<Parameters<typeof resolveEdge>[0]> = {}) =>
	resolveEdge({
		atRoot: false,
		canGoBack: true,
		isDesktop: false,
		hasIframeOverlay: false,
		hasPluginBackScreen: true,
		pathname: "/fixture/search",
		...input,
	});

describe("resolveEdge", () => {
	it.each([
		{
			input: { pathname: "/e/entity-1" },
			expected: { compact: true, intent: "back", owner: "plugin" },
			name: "plugin to entity in the same document with generic readiness",
		},
		{
			name: "saved view to entity without plugin readiness",
			expected: { compact: true, intent: "back", owner: "kernel" },
			input: { pathname: "/e/entity-1", hasPluginBackScreen: false },
		},
		{
			name: "direct entity entry with no history",
			expected: { compact: true, owner: "kernel", intent: "drawer" },
			input: { canGoBack: false, pathname: "/e/entity-1", hasPluginBackScreen: false },
		},
		{
			name: "workspace root",
			input: { atRoot: true, pathname: "/fixture" },
			expected: { compact: true, owner: "kernel", intent: "drawer" },
		},
		{
			input: { isDesktop: true },
			name: "desktop child with no interactive edge",
			expected: { compact: false, intent: "back", owner: "kernel" },
		},
		{
			name: "iframe overlay at the root on desktop",
			expected: { compact: false, intent: "back", owner: "iframe-overlay" },
			input: {
				atRoot: true,
				isDesktop: true,
				canGoBack: false,
				pathname: "/fixture",
				hasIframeOverlay: true,
			},
		},
	] as const)("resolves $name", ({ input, expected }) => {
		expect(resolve(input)).toEqual(expected);
	});

	it("routes edge Back to an iframe overlay and restores ownership after it closes", () => {
		expect(resolve({ hasIframeOverlay: true })).toEqual({
			compact: true,
			intent: "back",
			owner: "iframe-overlay",
		});
		expect(resolve({ hasIframeOverlay: false })).toEqual({
			compact: true,
			intent: "back",
			owner: "plugin",
		});
	});

	it("offers no drawer on the customize route even with nothing to pop", () => {
		expect(
			resolve({ canGoBack: false, pathname: "/navigation", hasPluginBackScreen: false }),
		).toEqual({ compact: true, intent: "none", owner: "kernel" });
	});
});

describe("hasNavigationChrome", () => {
	it("withholds the workspace chrome from every route that owns its own back control", () => {
		expect(hasNavigationChrome("/fixture")).toBe(true);
		expect(hasNavigationChrome("/v/all-items")).toBe(true);
		expect(hasNavigationChrome("/settings/account")).toBe(false);
		expect(hasNavigationChrome("/navigation")).toBe(false);
	});
});
