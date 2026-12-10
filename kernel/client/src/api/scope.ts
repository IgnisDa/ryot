import type { PageFrameConstraint } from "@ryot-io/contract/modules/pages/identity";

import type { ServerOrigin } from "#/api/origin";

export type ApiScope = {
	readonly userId: string;
	readonly serverUrl: ServerOrigin;
	readonly pageFrame?: PageFrameConstraint;
};

export const apiScopeKey = (scope: ApiScope) => {
	return JSON.stringify([scope.serverUrl, scope.userId]);
};
