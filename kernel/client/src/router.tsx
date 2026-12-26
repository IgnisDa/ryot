import type { UsagePlace } from "@ryot-io/contract/modules/account/usage";
import { createRouter as createTanStackRouter, type RouterHistory } from "@tanstack/react-router";

import { clientLoginFor } from "#/api/login";
import { mainViewRouterOptions } from "#/modules/navigation/main-view";
import { PageNotFound } from "#/modules/navigation/not-found";
import { createVisitHistory } from "#/modules/navigation/visit-history";
import type { RouterContext } from "#/routes/__root";
import { routeTree } from "#/routeTree.gen";

type RouterApplicationContext = Omit<RouterContext, "getLogin" | "hostedOAuthQuery">;

export function getRouter(
	context: RouterApplicationContext,
	history: RouterHistory = createVisitHistory(context.backInterceptors),
) {
	const reload: { current?: () => void } = {};
	const router = createTanStackRouter({
		history,
		routeTree,
		...mainViewRouterOptions,
		defaultPreload: "intent",
		defaultPreloadStaleTime: 30_000,
		defaultNotFoundComponent: PageNotFound,
		context: {
			...context,
			// Parsed router locations reserialize search parameters; OAuth signatures require the raw query.
			hostedOAuthQuery: () => history.location.search.slice(1),
			getLogin: clientLoginFor(context.runtime, context.theme, () => reload.current?.()),
		},
	});

	reload.current = () => void router.invalidate();
	return router;
}

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof getRouter>;
	}

	interface HistoryState {
		ryotEntryKey?: string;
		ryotPlace?: undefined | UsagePlace;
	}
}
