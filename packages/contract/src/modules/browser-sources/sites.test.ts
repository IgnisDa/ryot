import { expect, it } from "bun:test";

import { Schema } from "effect";

import { BrowserSite, browserSiteOf, isExcludedBrowserSite } from "./sites";

it("excludes a site with everything under it but not a name that merely ends alike", () => {
	const excluded = ["example.com"];
	expect(isExcludedBrowserSite("https://www.example.com/watch", excluded)).toBe(true);
	expect(isExcludedBrowserSite("https://video.example.com/", excluded)).toBe(true);
	expect(isExcludedBrowserSite("https://notexample.com/", excluded)).toBe(false);
	expect(isExcludedBrowserSite("https://example.com.test/", excluded)).toBe(false);
});

it("accepts only the site a browser derives from an address", () => {
	const isSite = Schema.is(BrowserSite);
	expect(isSite(browserSiteOf("https://www.Example.com:8443/path"))).toBe(true);
	for (const value of ["Example.com", "www.example.com", "example.com/path", "a b", "x@y.com"]) {
		expect(isSite(value)).toBe(false);
	}
});
