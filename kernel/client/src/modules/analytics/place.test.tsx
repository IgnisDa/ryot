import { expect, test } from "bun:test";

import { ServerOrigin } from "#/api/origin";

import { usagePlaceHeaders } from "./place";

const scope = { userId: "user-1", serverUrl: ServerOrigin.make("https://ryot.example") };
const placeAt = (pathname: string, state: unknown = null) => {
	window.history.replaceState(state, "", pathname);
	return usagePlaceHeaders(scope);
};

test("names the control that opened a page, its screen otherwise, and never an unlisted place", () => {
	expect(placeAt("/e/item-1", { ryotPlace: "search" })).toEqual({ "x-ryot-place": "search" });
	expect(placeAt("/e/item-1", { ryotPlace: "item-1" })).toEqual({ "x-ryot-place": "item" });
	expect(placeAt("/navigation")).toEqual({ "x-ryot-place": "other" });
	expect(usagePlaceHeaders({ ...scope, place: "follow-up" })).toEqual({
		"x-ryot-place": "follow-up",
	});
	placeAt("/");
});
