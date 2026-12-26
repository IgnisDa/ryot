import { describe, expect, it } from "bun:test";

import {
	CLOUD_ORIGIN,
	parseServerSelection,
	resolveServerOrigin,
	serverApiUrl,
} from "#/api/origin";

describe("server origins", () => {
	it("resolves cloud independently of the entered value", () => {
		expect(resolveServerOrigin("cloud", "not a URL")).toEqual({ ok: true, origin: CLOUD_ORIGIN });
		expect(resolveServerOrigin("self-hosted", " https://app.ryot.io/ ")).toEqual({
			ok: true,
			origin: CLOUD_ORIGIN,
		});
	});

	it("normalizes a self-hosted origin and constructs its API URL", () => {
		const result = resolveServerOrigin("self-hosted", " https://example.com:8443/ ");
		expect(result).toEqual<unknown>({ ok: true, origin: "https://example.com:8443" });
		if (result.ok) {
			expect(serverApiUrl(result.origin)).toBe("https://example.com:8443/api");
		}
	});

	it.each([
		[" example.com/ ", "https://example.com"],
		["192.168.1.20:8443", "https://192.168.1.20:8443"],
		["localhost:8000", "https://localhost:8000"],
	])("assumes HTTPS for the typed address %s", (value, origin) => {
		expect(resolveServerOrigin("self-hosted", value)).toEqual<unknown>({ origin, ok: true });
	});

	it.each([
		"",
		"example.com",
		"ftp://example.com",
		"http://example.com",
		"http://192.168.1.20:8000",
		"https://",
		"https://user@example.com",
		"https://example.com/ryot",
		"https://example.com/path?query=1",
		"https://example.com/#fragment",
	])("rejects malformed, unsupported or insecure self-hosted origin %s", (value) => {
		expect(parseServerSelection(value)).toEqual({ ok: false, reason: "invalid-server-origin" });
	});

	it.each(["", "http://example.com", "user@example.com", "example.com/ryot"])(
		"rejects the typed address %s",
		(value) => {
			expect(resolveServerOrigin("self-hosted", value)).toEqual({
				ok: false,
				reason: "invalid-server-origin",
			});
		},
	);
});
