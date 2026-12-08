import { describe, expect, it } from "bun:test";

import type { SearchProviderEntitiesResponse } from "@ryot-io/contract/modules/entity-providers/schemas";
import { formattersFor } from "@ryot-io/i18n/formatters";

import { describeProviderSearchResultItem } from "#/modules/provider-add/result-display";

type Item = SearchProviderEntitiesResponse["items"][number];

const formatters = formattersFor("en");

const item = (overrides: Partial<Item>): Item => ({
	title: "Example item",
	externalId: "external-1",
	...overrides,
});

describe("provider search result display", () => {
	it("returns the direct image url and title", () => {
		const display = describeProviderSearchResultItem(
			item({ imageUrl: "https://images.test/item.jpg" }),
			formatters,
		);

		expect(display.imageUrl).toBe("https://images.test/item.jpg");
		expect(display.title).toBe("Example item");
	});

	it("formats ordered mixed metadata", () => {
		const display = describeProviderSearchResultItem(
			item({ metadata: ["Alex Doe", 2024, "Featured"] }),
			formatters,
		);

		expect(display.metaText).toBe("Alex Doe, 2024, Featured");
	});

	it("has no meta text when metadata is omitted", () => {
		expect(describeProviderSearchResultItem(item({}), formatters).metaText).toBeUndefined();
	});
});
