import { describe, expect, it } from "bun:test";

import { analyticsPath, umamiEndpoint, umamiRequestBody } from "./payload";

const settings = { websiteId: "website-id", hostUrl: "https://umami.example.com" };

const environment = { referrer: "", screen: "390x844", language: "en-US", hostname: "app.ryot.io" };

describe("umamiEndpoint", () => {
	it("appends the collect path and drops trailing slashes", () => {
		expect(umamiEndpoint("https://umami.example.com//")).toBe("https://umami.example.com/api/send");
	});
});

describe("analyticsPath", () => {
	it("keeps identifiers as placeholders and trims index slashes", () => {
		expect(analyticsPath("/e/$entityId", { entityId: "entity-1" })).toBe("/e/$entityId");
		expect(analyticsPath("/settings/", {})).toBe("/settings");
		expect(analyticsPath("/", {})).toBe("/");
	});

	it("reports plugin and saved view names", () => {
		expect(
			analyticsPath("/v/p/$publisher/$name/$slug", {
				name: "media",
				slug: "movies",
				publisher: "ryot",
			}),
		).toBe("/v/p/ryot/media/movies");
		expect(analyticsPath("/p/$publisher/$name/$", { name: "media", publisher: "ryot" })).toBe(
			"/p/ryot/media/$",
		);
	});
});

describe("umamiRequestBody", () => {
	it("records a bare event as a page view for the account", () => {
		const body = umamiRequestBody({
			settings,
			environment,
			type: "event",
			distinctId: "account-id",
			event: { url: "/settings" },
		});
		expect(body.payload).not.toHaveProperty("name");
		expect(body.payload).not.toHaveProperty("data");
		expect(body).toEqual({
			type: "event",
			payload: {
				referrer: "",
				id: "account-id",
				url: "/settings",
				language: "en-US",
				screen: "390x844",
				title: "/settings",
				website: "website-id",
				hostname: "app.ryot.io",
			},
		});
	});

	it("includes the name and data for a custom event", () => {
		const body = umamiRequestBody({
			settings,
			environment,
			type: "event",
			distinctId: "account-id",
			event: { name: "Deploy Import", url: "/settings/imports", data: { source: "trakt" } },
		});
		expect(body.payload).toMatchObject({ name: "Deploy Import", data: { source: "trakt" } });
	});
});
