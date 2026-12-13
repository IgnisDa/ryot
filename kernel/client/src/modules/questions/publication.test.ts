import { describe, expect, it } from "bun:test";

import { type Publication, publicationHtml } from "./publication";

const publication = (overrides: Partial<Publication> = {}): Publication => ({
	locale: "en",
	direction: "ltr",
	title: "Evenings",
	summary: "2 results",
	rows: [
		{ key: "a", share: 100, label: "October", count: "3 times", measure: "12 km" },
		{ key: "b", share: 33.33, measure: null, count: "1 time", label: "November" },
	],
	...overrides,
});

describe("publication HTML", () => {
	it("renders the title, summary, and each row's figures", () => {
		const html = publicationHtml(publication());
		expect(html.startsWith("<!doctype html>")).toBe(true);
		expect(html).toContain('<html lang="en" dir="ltr">');
		expect(html).toContain("<title>Evenings</title>");
		expect(html).toContain("<h1>Evenings</h1>");
		expect(html).toContain('<p class="summary">2 results</p>');
		expect(html).toContain(
			'<span class="label">October</span><span class="figures"><span class="measure">12 km</span><span class="count">3 times</span>',
		);
		expect(html).toContain(
			'<span class="label">November</span><span class="figures"><span class="count">1 time</span>',
		);
		expect(html).toContain('style="width:33.33%"');
	});

	it("escapes every untrusted value", () => {
		const html = publicationHtml(
			publication({
				locale: 'en"><script>',
				title: "</title><script>alert(1)</script>",
				rows: [
					{
						key: "a",
						share: 100,
						count: "1 time",
						measure: "<b>5</b> km",
						label: `<img src=x onerror="alert('x')"> & co`,
					},
				],
			}),
		);
		expect(html).not.toContain("<script");
		expect(html).not.toContain("<img");
		expect(html).not.toContain("<b>");
		expect(html).toContain('lang="en&#34;&#62;&#60;script&#62;"');
		expect(html).toContain(
			"<title>&#60;/title&#62;&#60;script&#62;alert(1)&#60;/script&#62;</title>",
		);
		expect(html).toContain("&#60;img src=x onerror=&#34;alert(&#39;x&#39;)&#34;&#62; &#38; co");
	});

	it("blocks scripts and every external asset", () => {
		const html = publicationHtml(publication());
		expect(html).toContain(
			`content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"`,
		);
		expect(html).toContain('<meta name="referrer" content="no-referrer">');
		expect(html).not.toMatch(/<script|<link|<img|<a |src=|href=|url\(|@import|https?:/);
	});
});
