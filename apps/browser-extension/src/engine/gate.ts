import type {
	BrowserConfiguration,
	BrowserIntegration,
} from "@ryot-io/contract/modules/browser-sources/connection";
import { isExcludedBrowserSite } from "@ryot-io/contract/modules/browser-sources/sites";

import type { Grant } from "./state";

type Grants = Readonly<Record<string, Grant>>;

const urlDetails: ReadonlyArray<Grant["url"]> = ["host", "path", "full"];

export const grantFor = (integration: BrowserIntegration): Grant => ({
	url: integration.url,
	page: integration.page,
	kind: integration.observe.kind,
});

/** Whether a person allowed everything the integration asks for now. */
export const isAllowed = (integration: BrowserIntegration, grants: Grants) => {
	const grant = grants[integration.id];
	return (
		grant !== undefined &&
		grant.kind === integration.observe.kind &&
		urlDetails.indexOf(integration.url) <= urlDetails.indexOf(grant.url) &&
		integration.page.every((fact) => grant.page.includes(fact))
	);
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
