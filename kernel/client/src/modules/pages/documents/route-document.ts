import { useRouterState } from "@tanstack/react-router";
import { createContext } from "react";

declare module "@tanstack/react-router" {
	interface StaticDataRouteOption {
		readonly clientPage?: boolean;
	}
}

export const VisibleClientPageContext = createContext(false);

export const useRouteDocument = () =>
	useRouterState({
		select: ({ matches }) => {
			const leaf = matches.at(-1);
			const data = leaf?.loaderData;
			return leaf?.status === "success" && data && typeof data === "object" && "clientPage" in data
				? data.clientPage
				: undefined;
		},
	});
