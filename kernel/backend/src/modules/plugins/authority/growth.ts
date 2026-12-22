import { BrowserUrlDetail } from "@ryot-io/contract/modules/browser-sources/schemas";
import type { PluginAuthorityChange } from "@ryot-io/contract/modules/plugins/authority";
import {
	ANY_HTTPS_ORIGIN,
	httpOriginAllows,
	httpOriginPattern,
} from "@ryot-io/contract/modules/plugins/http-origins";
import { stableStringify } from "@ryot-io/ts-utils/json";

import type { PluginAuthority, PluginAuthorityItem } from "./projection";

const missing = (base: ReadonlyArray<string>, candidate: ReadonlyArray<string>) => {
	const known = new Set(base);
	return candidate.filter((value) => !known.has(value));
};

const newItems = (
	base: ReadonlyArray<PluginAuthorityItem>,
	candidate: ReadonlyArray<PluginAuthorityItem>,
) => {
	const known = new Set(base.map(({ key }) => key));
	return candidate.flatMap(({ key, change }) => (known.has(key) ? [] : [change]));
};

const coveredOrigin = (base: ReadonlyArray<string>, origin: string) =>
	base.some(
		(declared) =>
			declared === origin ||
			((declared === ANY_HTTPS_ORIGIN || httpOriginPattern(origin) === null) &&
				httpOriginAllows(declared, origin)),
	);

/**
 * What `candidate` may do that `base` may not, in a stable order. A `null` base, a first
 * installation or an active revision this release cannot read, grants nothing.
 */
export const authorityGrowth = (
	base: null | PluginAuthority,
	candidate: PluginAuthority,
): ReadonlyArray<PluginAuthorityChange> => {
	const changes: ReadonlyArray<PluginAuthorityChange> = [
		...candidate.origins.flatMap((origin): ReadonlyArray<PluginAuthorityChange> =>
			coveredOrigin(base?.origins ?? [], origin) ? [] : [{ origin, kind: "site" }],
		),
		...newItems(base?.enteredServers ?? [], candidate.enteredServers),
		...candidate.oauthProviders.flatMap((provider): ReadonlyArray<PluginAuthorityChange> => {
			const approved = base?.oauthProviders.find(({ slug }) => slug === provider.slug);
			if (approved === undefined) {
				const { name, sites, scopes } = provider;
				return [{ name, sites, scopes, kind: "oauth-provider" }];
			}
			const sites = missing(approved.sites, provider.sites);
			const scopes = missing(approved.scopes, provider.scopes);
			return sites.length === 0 && scopes.length === 0
				? []
				: [{ sites, scopes, name: provider.name, kind: "oauth-access" }];
		}),
		...newItems(base?.schedules ?? [], candidate.schedules),
		...newItems(base?.reactions ?? [], candidate.reactions),
		...candidate.operations.flatMap((operation): ReadonlyArray<PluginAuthorityChange> => {
			const { auth, title } = operation;
			const approved = base?.operations.find(({ slug }) => slug === operation.slug);
			if (approved === undefined) {
				return [{ auth, title, reason: "added", kind: "operation" }];
			}
			return approved.auth === auth ? [] : [{ auth, title, reason: "access", kind: "operation" }];
		}),
		...newItems(base?.memberships ?? [], candidate.memberships),
		...newItems(base?.dataShape ?? [], candidate.dataShape),
		...newItems(base?.ingestion ?? [], candidate.ingestion),
		...candidate.browserSources.flatMap(
			({ slug, change }): ReadonlyArray<PluginAuthorityChange> => {
				const approved = base?.browserSources.find((source) => source.slug === slug)?.change;
				return approved !== undefined &&
					approved.observes === change.observes &&
					missing(approved.page, change.page).length === 0 &&
					BrowserUrlDetail.literals.indexOf(change.url) <=
						BrowserUrlDetail.literals.indexOf(approved.url)
					? []
					: [change];
			},
		),
		...newItems(base?.reach ?? [], candidate.reach),
		...newItems(base?.capabilities ?? [], candidate.capabilities),
	];
	return [...new Map(changes.map((change) => [stableStringify(change), change])).values()];
};
