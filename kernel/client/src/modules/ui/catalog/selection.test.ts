import { describe, expect, it } from "bun:test";

import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { testFormatters } from "@ryot-io/kernel-messages/testing";

import { availableCatalogEntries, type CatalogEntry, groupCatalogEntries } from "./selection";

const source = (input: {
	name: string;
	slug: string;
	description?: string;
	isAvailable?: boolean;
	packageId: PluginPackageId;
}) => ({
	name: input.name,
	slug: input.slug,
	packageId: input.packageId,
	isAvailable: input.isAvailable ?? true,
	description: input.description ?? `${input.name} description`,
});

const toEntry = (item: ReturnType<typeof source>): CatalogEntry => ({
	key: item.slug,
	name: item.name,
	description: item.description,
	isAvailable: item.isAvailable,
	group: { key: item.packageId, heading: item.packageId },
	requirement: item.isAvailable ? undefined : "Not ready.",
});

const fixture = PluginPackageId.make("ryot/fixture");
const otherTracker = PluginPackageId.make("test/other-tracker");

const sources = [
	source({ packageId: fixture, name: "Beta Service", slug: "beta-service" }),
	source({ packageId: fixture, isAvailable: false, name: "Alpha Service", slug: "alpha-service" }),
	source({ name: "Gamma Service", slug: "gamma-service", packageId: otherTracker }),
];

describe("catalog selection", () => {
	it("groups by the group each entry names and sorts entries by name", () => {
		const groups = groupCatalogEntries(sources, "", toEntry, testFormatters.compareText);

		expect(groups.map((group) => group.heading)).toEqual(["ryot/fixture", "test/other-tracker"]);
		expect(groups.map((group) => group.key)).toEqual(["ryot/fixture", "test/other-tracker"]);
		expect(groups[0]?.entries.map((entry) => entry.name)).toEqual([
			"Alpha Service",
			"Beta Service",
		]);
	});

	it("matches the query against names and descriptions", () => {
		expect(
			groupCatalogEntries(sources, "beta service", toEntry, testFormatters.compareText)[0]?.entries,
		).toHaveLength(1);
		expect(
			groupCatalogEntries(
				sources,
				"gamma service description",
				toEntry,
				testFormatters.compareText,
			)[0]?.entries.map(({ key }) => key),
		).toEqual(["gamma-service"]);
		expect(
			groupCatalogEntries(sources, "nothing here", toEntry, testFormatters.compareText),
		).toEqual([]);
	});

	it("collects only the entries that can be chosen", () => {
		expect(
			availableCatalogEntries(
				groupCatalogEntries(sources, "", toEntry, testFormatters.compareText),
			).map(({ key }) => key),
		).toEqual(["beta-service", "gamma-service"]);
	});
});
