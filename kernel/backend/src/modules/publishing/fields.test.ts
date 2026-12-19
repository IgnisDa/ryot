import { expect, it } from "bun:test";

import type { BrowseField, BrowseSharing } from "@ryot-io/contract/modules/filters/browse";
import { testPluginPackageId } from "@ryot-io/contract/testing";
import { column, table } from "@ryot-io/ryotql";

import { filterFieldKeys, isFilled, offeredFields, publishedValue, sortFieldKey } from "./fields";

type OfferedSchema = Parameters<typeof offeredFields>[0][number];

const PACKAGE_ID = testPluginPackageId();
const label = { args: {}, key: "field", namespace: "test" };
const value = (
	key: string,
	type: "date" | "text" | "number",
	sharing?: BrowseSharing,
): BrowseField => ({
	key,
	type,
	label,
	kind: "value",
	...(sharing ? { sharing } : {}),
	expression: column(table("entity", "subject"), "name"),
});

const entitySchema = (
	slug: string,
	fields: readonly BrowseField[],
	rest: Partial<OfferedSchema> = {},
): OfferedSchema => ({
	slug,
	isEffective: true,
	browse: { fields },
	packageId: PACKAGE_ID,
	pluginScope: "system",
	pluginId: "plugin-id",
	...rest,
});

it("offers only what a plugin marked, and merges the same field across its types", () => {
	const offered = offeredFields([
		entitySchema("book", [
			value("year", "number", { as: "year", about: "item", included: true }),
			value("rating", "number", { about: "owner" }),
			value("secret", "text"),
		]),
		entitySchema("movie", [
			value("year", "number", { as: "year", about: "item", included: true }),
			value("rating", "text", { about: "owner" }),
		]),
		entitySchema("retired", [value("old", "text", { about: "item" })], { isEffective: false }),
	]);
	expect(
		[...offered.values()].map(({ id, type, about, included, declarations }) => [
			id,
			type,
			about,
			included,
			[...declarations.keys()],
		]),
	).toEqual([
		[`system:${PACKAGE_ID}/year`, "year", "item", true, ["plugin-id/book", "plugin-id/movie"]],
		[`system:${PACKAGE_ID}/rating`, "number", "owner", false, ["plugin-id/book"]],
	]);
});

it("publishes a value only in the form its field promises", () => {
	expect(publishedValue("1937", "year")).toBe(1937);
	expect(publishedValue("soon", "number")).toBeNull();
	expect(publishedValue("", "text")).toBeNull();
	expect(publishedValue(0, "rating")).toBe(0);
	expect(publishedValue("2026-02-01", "date")).toBe("2026-02-01");
	expect(publishedValue("someday", "date")).toBeNull();
	expect(publishedValue(["Calm", "", 3, "Warm"], "text-list")).toEqual(["Calm", "Warm"]);
	expect(publishedValue([], "enum-list")).toBeNull();
	expect(publishedValue({ hidden: "value" }, "text")).toBeNull();
	expect([0, false, null, undefined].some(isFilled)).toBe(false);
	expect(["", 2, true, ["Calm"]].every(isFilled)).toBe(true);
});

it("finds every field a filter and a sort depend on", () => {
	expect(
		filterFieldKeys({
			type: "and",
			filters: [
				{ value: 4, field: "rating", operator: "gte" },
				{ type: "not", filter: { value: 1, operator: "eq", field: "status" } },
			],
		}),
	).toEqual(["rating", "status"]);
	expect(filterFieldKeys(undefined)).toEqual([]);
	expect(sortFieldKey("published-year-desc")).toBe("published-year");
});
