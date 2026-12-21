import { describe, expect, it } from "bun:test";

import { testFormatters } from "@ryot-io/kernel-messages/testing";
import { assert } from "@ryot-io/testing/assert";

import { decodeShowSummary } from "../../tests/client/show/summary-fixture";
import { watchProviderAsset, watchProviderGroups, watchProviderLink } from "./watch-providers";

describe("show watch providers", () => {
	it("shows manually entered providers without requiring optional links or logos", () => {
		const show = decodeShowSummary({
			watchProviders: [{ country: "US", providers: [{ name: "Custom", offers: ["stream"] }] }],
		});
		const [group] = watchProviderGroups(testFormatters, show, "US");
		assert(group !== undefined);
		const [provider] = group.providers;
		assert(provider !== undefined);
		expect(provider.name).toBe("Custom");
		expect(watchProviderLink(show, "US")).toBeUndefined();
		expect(watchProviderAsset(provider)).toBeUndefined();
	});

	it("groups the region's providers by offer kind in contract order", () => {
		expect(
			watchProviderGroups(testFormatters, decodeShowSummary(), "US").map((group) => ({
				offer: group.offer,
				providers: group.providers.map((provider) => provider.name),
			})),
		).toEqual([
			{ offer: "stream", providers: ["Netflix"] },
			{ offer: "rent", providers: ["Apple TV"] },
			{ offer: "buy", providers: ["Apple TV"] },
		]);
	});
});
