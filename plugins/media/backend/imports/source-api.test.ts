import { expect } from "bun:test";

import { it } from "@voila.dev/effect-bun-test";

import { normalizeSourceApiUrl, sourceApiUrl } from "./source-api";

it("normalizes source URLs before building API requests", () => {
	expect(normalizeSourceApiUrl(" https://user:secret@example.com/root/?stale=1#hash ")).toBe(
		"https://example.com/root",
	);
	expect(sourceApiUrl("https://example.com/root/", "/items", { page: 2, enabled: true })).toBe(
		"https://example.com/root/items?page=2&enabled=true",
	);
});

it("rejects non-HTTP source URLs", () => {
	expect(() => normalizeSourceApiUrl("file:///tmp/export.json")).toThrow(
		"Import source URL must use http or https",
	);
});
