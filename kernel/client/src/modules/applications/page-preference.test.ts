import { describe, expect, it } from "bun:test";

import { preferredPageSearch } from "#/modules/applications/page-preference";

const layouts = ["grid", "table"] as const;
const preference = { layout: "table", key: "all-samples", sort: "score-desc" } as const;

describe("preferred page search", () => {
	it("skips a remembered layout the page no longer offers and an empty preference", () => {
		expect(preferredPageSearch({ ...preference, sort: null }, ["grid"], {})).toBeNull();
		expect(
			preferredPageSearch({ ...preference, sort: null, layout: null }, layouts, {}),
		).toBeNull();
		expect(preferredPageSearch(null, layouts, {})).toBeNull();
	});
});
