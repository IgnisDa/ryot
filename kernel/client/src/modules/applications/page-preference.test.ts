import { describe, expect, it } from "bun:test";

import { pagePreferenceChange, preferredPageSearch } from "#/modules/applications/page-preference";

const layouts = ["grid", "table"] as const;
const preference = { layout: "table", key: "all-samples", sort: "score-desc" } as const;

describe("preferred page search", () => {
	it("fills only the controls the address leaves out", () => {
		expect(preferredPageSearch(preference, layouts, {})).toEqual({
			layout: "table",
			sort: "score-desc",
		});
		expect(preferredPageSearch(preference, layouts, { sort: "title-asc" })).toEqual({
			layout: "table",
		});
		expect(
			preferredPageSearch(preference, layouts, { layout: "grid", sort: "title-asc" }),
		).toBeNull();
	});

	it("skips a remembered layout the page no longer offers and an empty preference", () => {
		expect(preferredPageSearch({ ...preference, sort: null }, ["grid"], {})).toBeNull();
		expect(
			preferredPageSearch({ ...preference, sort: null, layout: null }, layouts, {}),
		).toBeNull();
		expect(preferredPageSearch(null, layouts, {})).toBeNull();
	});
});

describe("page preference change", () => {
	it("keeps only the controls the person changed", () => {
		expect(
			pagePreferenceChange({ filters: null, search: "dune", sort: "title-asc" }, layouts, {
				sort: "title-asc",
			}),
		).toBeNull();
		expect(pagePreferenceChange({ search: null, sort: "title-desc" }, layouts, {})).toEqual({
			sort: "title-desc",
		});
		expect(pagePreferenceChange({ layout: "table" }, layouts, { sort: "title-asc" })).toEqual({
			layout: "table",
		});
	});

	it("records clearing the sort", () => {
		expect(pagePreferenceChange({ sort: null }, layouts, { sort: "title-asc" })).toEqual({
			sort: null,
		});
		expect(pagePreferenceChange({ sort: null }, layouts, {})).toBeNull();
	});

	it("ignores unchanged and unavailable layouts", () => {
		expect(pagePreferenceChange({ layout: "table" }, layouts, { layout: "table" })).toBeNull();
		expect(pagePreferenceChange({ layout: "list" }, layouts, {})).toBeNull();
		expect(pagePreferenceChange({ layout: "masonry" }, layouts, {})).toBeNull();
		expect(pagePreferenceChange({ layout: null }, layouts, { layout: "grid" })).toBeNull();
	});
});
