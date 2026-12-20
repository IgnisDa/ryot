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
	it("formats ordered mixed metadata", () => {
		const display = describeProviderSearchResultItem(
			item({ metadata: ["Alex Doe", 2024, "Featured"] }),
			t,
		);

		expect(display.metaText).toBe("Alex Doe · 2024 · Featured");
	});
});
