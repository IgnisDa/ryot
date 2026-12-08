import { describe, expect, it } from "bun:test";

import type { SearchProviderEntitiesResponse } from "@ryot-io/contract/modules/entity-providers/schemas";
import type { Message } from "@ryot-io/i18n/message";
import { testKernelText, testText } from "@ryot-io/kernel-messages/testing";

import { describeProviderSearchResultItem } from "#/modules/provider-add/result-display";

type Item = SearchProviderEntitiesResponse["items"][number];

const t = (message: Message) => testText(testKernelText(message));

const item = (overrides: Partial<Item>): Item => ({
	title: "Example item",
	externalId: "external-1",
	...overrides,
});

describe("provider search result display", () => {
	it("returns the direct image url and title", () => {
		const display = describeProviderSearchResultItem(
			item({ imageUrl: "https://images.test/item.jpg" }),
			t,
		);

		expect(display.imageUrl).toBe("https://images.test/item.jpg");
		expect(display.title).toBe("Example item");
	});

	it("formats ordered mixed metadata", () => {
		const display = describeProviderSearchResultItem(
			item({ metadata: ["Alex Doe", 2024, "Featured"] }),
			t,
		);

		expect(display.metaText).toBe("Alex Doe · 2024 · Featured");
	});

	it("has no meta text when metadata is omitted", () => {
		expect(describeProviderSearchResultItem(item({}), t).metaText).toBeUndefined();
	});
});
