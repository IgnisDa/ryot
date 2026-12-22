import { Schema } from "effect";

import { BROWSER_SOURCE_LIMITS } from "./schemas";

/** The site of a web address: its host without `www.`. */
export const browserSiteOf = (url: string) =>
	URL.parse(url)?.hostname.replace(/^www\./, "") ?? null;

/** The site meant by typed text: an address, or a site with or without `www.`. */
export const browserSiteFromText = (text: string) =>
	browserSiteOf(/^https?:\/\//i.test(text) ? text : `https://${text}`);

export const BrowserSite = Schema.NonEmptyString.check(
	Schema.makeFilter(
		(site) => browserSiteOf(`https://${site}/`) === site || "Expected a site such as example.com",
	),
);

/** Sites a person keeps their browsers from reporting, with everything under them. */
export const ExcludedBrowserSites = Schema.Array(BrowserSite).check(
	Schema.isUnique(),
	Schema.isMaxLength(BROWSER_SOURCE_LIMITS.excludedSites),
);

export const isExcludedBrowserSite = (url: string, excluded: ReadonlyArray<string>) => {
	const site = browserSiteOf(url);
	return site !== null && excluded.some((entry) => site === entry || site.endsWith(`.${entry}`));
};
