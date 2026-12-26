import { expect, it } from "bun:test";

import { declaredBrowserPage, observedBrowserPage } from "./pages";

const page = {
	title: "A clip",
	headings: ["A clip", "2024"],
	structuredData: [{ "@type": "VideoObject" }],
	url: "https://person:secret@video.example:8443/watch/1?id=2#t=30",
};

it("shares only the address detail and page facts a plugin declared", () => {
	expect(declaredBrowserPage(page, { page: [], url: "host" })).toEqual({
		url: "https://video.example:8443/",
	});
	expect(declaredBrowserPage(page, { url: "path", page: ["title"] })).toEqual({
		title: "A clip",
		url: "https://video.example:8443/watch/1",
	});
	expect(declaredBrowserPage(page, { url: "full", page: ["headings", "structured-data"] })).toEqual(
		{
			headings: page.headings,
			structuredData: page.structuredData,
			url: "https://video.example:8443/watch/1?id=2",
		},
	);
});

it("leaves page facts out of observations once the plugin recognizes pages", () => {
	const declared = { url: "path" as const, page: ["title" as const] };
	const url = "https://video.example:8443/watch/1";
	expect(observedBrowserPage(page, { ...declared, recognizes: true })).toEqual({ url });
	expect(observedBrowserPage(page, { ...declared, recognizes: false })).toEqual({
		url,
		title: "A clip",
	});
});
