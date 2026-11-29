import { describe, expect, it } from "bun:test";

import type { SearchProviderEntitiesResponse } from "@ryot-app/contract/modules/entity-providers/schemas";

import { describeProviderSearchResultItem } from "#/modules/provider-add/result-display";

type Item = SearchProviderEntitiesResponse["items"][number];

const item = (overrides: Partial<Item>): Item => ({
	title: "Example item",
	externalId: "external-1",
	...overrides,
});

describe("provider search result display", () => {
	it("returns the direct image url and title", () => {
		const display = describeProviderSearchResultItem(
			item({ imageUrl: "https://images.test/item.jpg" }),
		);

		expect(display.imageUrl).toBe("https://images.test/item.jpg");
		expect(display.title).toBe("Example item");
	});

	it("formats ordered mixed metadata", () => {
		const display = describeProviderSearchResultItem(
			item({ metadata: ["Alex Doe", 2024, "Featured"] }),
		);

		expect(display.metaText).toBe("Alex Doe · 2024 · Featured");
	});

	it("has no meta text when metadata is omitted", () => {
		expect(describeProviderSearchResultItem(item({})).metaText).toBeUndefined();
	});
});
