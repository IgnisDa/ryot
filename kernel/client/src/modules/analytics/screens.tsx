import { useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";

import { useRouteDocument } from "#/modules/pages/documents/route-document";

import { usageScreen } from "./place";
import { useUsage } from "./usage";

/** The plugin whose page is open, whether its address names the plugin or an item of it. */
const useOpenPlugin = () => {
	const document = useRouteDocument();
	const named = useRouterState({
		select: ({ matches }) => {
			const params = matches.at(-1)?.params;
			return params && "publisher" in params && "name" in params
				? `${params.publisher}/${params.name}`
				: undefined;
		},
	});
	if (named !== undefined || document === undefined) {
		return named;
	}
	const { identity } = document.prepared;
	return identity.contributors.flatMap((contributor) =>
		contributor.kind === "plugin" &&
		"pluginId" in identity &&
		contributor.pluginId === identity.pluginId
			? [contributor.packageId]
			: [],
	)[0];
};

/** Counts the screens someone opens, and coming back to one, once they agreed to share statistics. */
export function UsageScreens() {
	const { usage, status } = useUsage();
	const packageId = useOpenPlugin();
	const pathname = useRouterState({
		select: ({ matches }) => {
			const leaf = matches.at(-1);
			return leaf?.status === "success" ? leaf.pathname : undefined;
		},
	});
	useEffect(() => {
		usage?.refresh();
		const refresh = () => usage?.refresh();
		window.addEventListener("focus", refresh);
		return () => window.removeEventListener("focus", refresh);
	}, [usage]);
	const allowed = status?.allowed === true;
	useEffect(() => {
		if (allowed && pathname !== undefined) {
			usage?.track({ packageId, action: "screen", screen: usageScreen(pathname) });
		}
	}, [usage, allowed, pathname, packageId]);
	useEffect(() => {
		const active = () => {
			if (!document.hidden) {
				usage?.track({ action: "active" });
			}
		};
		document.addEventListener("visibilitychange", active);
		return () => document.removeEventListener("visibilitychange", active);
	}, [usage]);
	return null;
}
