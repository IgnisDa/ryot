import { describe, expect, it } from "bun:test";

import { ANY_HTTPS_ORIGIN, httpOriginAllows, httpOriginPattern } from "./http-origins";

describe("any HTTPS origin", () => {
	it("allows every HTTPS host and no plain HTTP one", () => {
		expect(httpOriginPattern("https://*")).toBe(ANY_HTTPS_ORIGIN);
		expect(httpOriginPattern("http://*")).toBeNull();
		expect(httpOriginAllows(ANY_HTTPS_ORIGIN, "https://feeds.example.com")).toBe(true);
		expect(httpOriginAllows(ANY_HTTPS_ORIGIN, "https://feeds.example.com:8443")).toBe(true);
		expect(httpOriginAllows(ANY_HTTPS_ORIGIN, "http://feeds.example.com")).toBe(false);
	});
});
