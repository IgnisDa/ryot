import { describe, expect, it } from "bun:test";

import { testFormatters } from "@ryot-app/kernel-messages/testing";
import { assert } from "@ryot-app/testing/assert";

import { decodeShowSummary } from "../../tests/client/show/summary-fixture";
import {
	viewerRegion,
	watchProviderAsset,
	watchProviderGroups,
	watchProviderLink,
} from "./watch-providers";

const usProviders = (providers: readonly Record<string, unknown>[]) => ({
	watchProviders: [{ providers, link: null, country: "US" }],
});

describe("show watch providers", () => {
	it("uses the saved viewing country instead of the browser region", () => {
		expect(viewerRegion({ viewingRegion: "IN" })).toBe("IN");
	});

	it("uses the browser region for automatic and unset preferences", () => {
		expect(viewerRegion({ viewingRegion: "auto" })).toBe(viewerRegion());
		expect(viewerRegion({})).toBe(viewerRegion());
	});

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

	it("omits empty country entries and providers without offers", () => {
		expect(
			watchProviderGroups(
				testFormatters,
				decodeShowSummary({ watchProviders: [null, { country: "US" }] }),
				"US",
			),
		).toEqual([]);
		expect(
			watchProviderGroups(
				testFormatters,
				decodeShowSummary({
					watchProviders: [{ country: "US", providers: [null, { name: "Unspecified" }] }],
				}),
				"US",
			),
		).toEqual([]);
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

	it("orders the providers within an offer by name", () => {
		const show = decodeShowSummary(
			usProviders([
				{ image: null, name: "Netflix", offers: ["stream"] },
				{ image: null, offers: ["stream"], name: "BBC iPlayer" },
			]),
		);
		const [stream] = watchProviderGroups(testFormatters, show, "US");
		assert(stream !== undefined);

		expect(stream.providers.map((provider) => provider.name)).toEqual(["BBC iPlayer", "Netflix"]);
	});

	it("reports no groups for a region the title is not carried in", () => {
		expect(watchProviderGroups(testFormatters, decodeShowSummary(), "FR")).toEqual([]);
		expect(
			watchProviderGroups(testFormatters, decodeShowSummary({ watchProviders: null }), "US"),
		).toEqual([]);
	});

	it("reports no groups and no link when the viewer's region is unknown", () => {
		expect(watchProviderGroups(testFormatters, decodeShowSummary(), undefined)).toEqual([]);
		expect(watchProviderLink(decodeShowSummary(), undefined)).toBeUndefined();
	});

	it("reads the link recorded for the region and omits regions without one", () => {
		expect(watchProviderLink(decodeShowSummary(), "US")).toBe(
			"https://www.themoviedb.org/tv/1/watch?locale=US",
		);
		expect(watchProviderLink(decodeShowSummary(), "GB")).toBeUndefined();
		expect(watchProviderLink(decodeShowSummary(), "FR")).toBeUndefined();
	});

	it("adapts a provider logo to a remote locator and drops a missing one", () => {
		const [netflix, appleTv] = watchProviderGroups(
			testFormatters,
			decodeShowSummary(),
			"US",
		).flatMap((group) => group.providers);
		assert(netflix !== undefined && appleTv !== undefined);

		expect(watchProviderAsset(netflix)).toEqual({
			type: "remote",
			url: "https://images.test/netflix.jpg",
		});
		expect(watchProviderAsset(appleTv)).toBeUndefined();
	});
});
