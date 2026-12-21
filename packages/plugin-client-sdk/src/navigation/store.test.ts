import { describe, expect, it } from "bun:test";

import type { PluginLogicalLocation, PluginRouteLocation } from "@ryot-io/plugin-client-contract";
import { createElement } from "react";

import { createPluginNavigationStore } from "./store";

const Home = () => null;
const Detail = () => null;
const resolve = (location: PluginLogicalLocation) => ({
	params: {},
	element: createElement(location.kind === "route" && location.path === "/" ? Home : Detail),
});
const routeLocation = (path: string, search = ""): PluginRouteLocation => ({
	path,
	search,
	kind: "route",
});
const location = (index: number, path: string, key = `k${index}`) => ({
	compact: true,
	edgeBack: index > 0,
	entry: { key, index, location: routeLocation(path) },
	leading: index > 0 ? ("back" as const) : ("drawer" as const),
});

describe("plugin navigation store", () => {
	it("keeps the viewport insets across locations and clears", () => {
		const store = createPluginNavigationStore(resolve, { safeAreaTop: 12, safeAreaBottom: 8 });
		store.setLocation(location(0, "/"));

		expect(store.getSnapshot()).toMatchObject({ safeAreaTop: 12, safeAreaBottom: 8 });

		store.setViewport({ safeAreaTop: 59, safeAreaBottom: 34 });
		store.setLocation(location(1, "/items/1"));

		expect(store.getSnapshot()).toMatchObject({ safeAreaTop: 59, safeAreaBottom: 34 });

		store.clear();

		expect(store.getSnapshot()).toMatchObject({ screens: [], safeAreaTop: 59, safeAreaBottom: 34 });
	});

	it("only completes the current transition", () => {
		const store = createPluginNavigationStore(resolve);
		store.setLocation(location(0, "/"));
		store.setLocation(location(1, "/items/1"));
		const transition = store.setLocation(location(0, "/")).transition;
		if (transition === undefined) {
			throw new Error("expected a pop transition");
		}

		store.completeTransition(transition.id + 1);
		expect(store.getSnapshot().transition).toBe(transition);
		store.completeTransition(transition.id);
		expect(store.getSnapshot().transition).toBeUndefined();
	});
});
