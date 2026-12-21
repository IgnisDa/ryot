import { describe, expect, it } from "bun:test";

import type { ShowEpisodeOrder } from "../../shared/show-episode-order";
import { orderByExternalIds, resolveShowEpisodeOrder } from "./episode-order-state";

const dvdOrder: ShowEpisodeOrder = {
	groups: [],
	type: "dvd",
	name: "DVD Order",
	description: null,
	externalId: "order-dvd",
};

describe("show episode order state", () => {
	it("falls back to aired order without a stored id or for one the show no longer offers", () => {
		expect(resolveShowEpisodeOrder([dvdOrder], null)).toBeNull();
		expect(resolveShowEpisodeOrder([dvdOrder], "order-gone")).toBeNull();
	});

	it("orders rows by their id's first position in the group", () => {
		const rows = [{ externalId: "s1e1" }, { externalId: "s1e2" }, { externalId: "s2e1" }];

		expect(orderByExternalIds(rows, ["s2e1", "s1e2", "missing", "s1e1", "s2e1"])).toEqual([
			{ externalId: "s2e1" },
			{ externalId: "s1e2" },
			{ externalId: "s1e1" },
		]);
	});
});
