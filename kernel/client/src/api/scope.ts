import type { UsagePlace } from "@ryot-io/contract/modules/account/usage";

import type { ServerOrigin } from "#/api/origin";

export type ApiScope = {
	readonly userId: string;
	readonly loginId?: string;
	readonly readOnlyFrame?: true;
	readonly serverUrl: ServerOrigin;
	/** Where a request started, when that is not the page that is open. */
	readonly place?: undefined | UsagePlace;
};

export const apiScopeKey = (scope: ApiScope) => {
	return JSON.stringify([scope.serverUrl, scope.userId]);
};
