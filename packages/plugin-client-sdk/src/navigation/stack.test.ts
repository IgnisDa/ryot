import { describe, expect, it } from "bun:test";

import type { PluginLogicalLocation, PluginRouteLocation } from "@ryot-io/plugin-client-contract";
import { createElement } from "react";

import { PLUGIN_SCREEN_STACK_LIMIT, type PluginScreen, reconcileStack } from "./stack";

const Home = () => null;
const Detail = () => null;

const resolve = (location: PluginLogicalLocation) => {
	if (location.kind === "route") {
		return { params: {}, element: createElement(location.path === "/" ? Home : Detail) };
	}
	return { params: {}, element: createElement(Detail) };
};

const routeLocation = (path: string, search = ""): PluginRouteLocation => ({
	path,
	search,
	kind: "route",
});

const entry = (index: number, path = `/p${index}`, key = `k${index}`) => ({
	key,
	index,
	location: routeLocation(path),
});

const build = (...indexes: readonly number[]) =>
	indexes.reduce<readonly PluginScreen[]>(
		(stack, index) => reconcileStack(stack, entry(index), resolve).stack,
		[],
	);

describe("reconcileStack", () => {
	it("pops back to a retained screen, keeping the entries beneath it", () => {
		const stack = build(0, 1, 2);
		const result = reconcileStack(stack, entry(1), resolve);

		expect(result.transition).toBe("pop");
		expect(result.stack.map((screen) => screen.key)).toEqual(["k0", "k1"]);
		expect(result.stack.at(-1)).toBe(stack[1]);
	});

	it("resets when popping to an index the stack never held", () => {
		const result = reconcileStack(build(0, 1, 2), entry(1, "/p1", "different"), resolve);

		expect(result.transition).toBe("reset");
		expect(result.stack).toHaveLength(1);
	});

	it("resets on a jump that is neither the next index nor a retained entry", () => {
		const result = reconcileStack(build(0, 1), entry(7), resolve);

		expect(result.transition).toBe("reset");
		expect(result.stack).toHaveLength(1);
	});

	it("drops the bottom entry once a push exceeds the retention limit", () => {
		const full = build(...Array.from({ length: PLUGIN_SCREEN_STACK_LIMIT }, (_, at) => at));
		const result = reconcileStack(full, entry(PLUGIN_SCREEN_STACK_LIMIT), resolve);

		expect(result.stack).toHaveLength(PLUGIN_SCREEN_STACK_LIMIT);
		expect(result.stack[0]?.key).toBe("k1");
	});
});
