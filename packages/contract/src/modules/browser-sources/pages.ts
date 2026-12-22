import type { BrowserPage, BrowserPageFact, BrowserUrlDetail } from "./schemas";

const urlWithDetail = (url: string, detail: BrowserUrlDetail) => {
	const address = new URL(url);
	address.username = "";
	address.password = "";
	address.hash = "";
	if (detail !== "full") {
		address.search = "";
	}
	if (detail === "host") {
		address.pathname = "/";
	}
	return address.href;
};

type DeclaredPage = {
	readonly url: BrowserUrlDetail;
	readonly page: ReadonlyArray<BrowserPageFact>;
};

/** The page an integration may receive: its address and facts cut down to what the plugin declared. */
export const declaredBrowserPage = (page: BrowserPage, declared: DeclaredPage): BrowserPage => ({
	url: urlWithDetail(page.url, declared.url),
	...(page.title !== undefined && declared.page.includes("title") ? { title: page.title } : {}),
	...(page.headings !== undefined && declared.page.includes("headings")
		? { headings: page.headings }
		: {}),
	...(page.structuredData !== undefined && declared.page.includes("structured-data")
		? { structuredData: page.structuredData }
		: {}),
});

/**
 * The page an observation carries. A provider that recognizes pages gets their facts only when it
 * recognizes them, and the subject it answered with the observation.
 */
export const observedBrowserPage = (
	page: BrowserPage,
	declared: DeclaredPage & { readonly recognizes: boolean },
) => declaredBrowserPage(page, declared.recognizes ? { page: [], url: declared.url } : declared);
