import type {
	BrowserConfiguration,
	BrowserIntegration,
} from "@ryot-io/contract/modules/browser-sources/connection";
import {
	type BrowserAccess,
	isWithinBrowserAccess,
} from "@ryot-io/contract/modules/browser-sources/schemas";
import { isExcludedBrowserSite } from "@ryot-io/contract/modules/browser-sources/sites";

type Grants = Readonly<Record<string, BrowserAccess>>;

export const accessOf = (integration: BrowserIntegration): BrowserAccess => ({
	url: integration.url,
	page: integration.page,
	observes: integration.observe.kind,
});

/** Whether a person allowed everything the integration asks for now. */
export const isAllowed = (integration: BrowserIntegration, grants: Grants) => {
	const grant = grants[integration.id];
	return grant !== undefined && isWithinBrowserAccess(accessOf(integration), grant);
};

/** The integrations that may receive something from a page, whatever they observe. */
export const receivers = (
	configuration: null | BrowserConfiguration,
	grants: Grants,
	url: string,
) =>
	(configuration?.integrations ?? []).filter(
		(integration) =>
			integration.blocked === null &&
			isAllowed(integration, grants) &&
			!isExcludedBrowserSite(url, integration.excludedSites),
	);
