import { describe, expect, it } from "bun:test";

import { buildViewExpressions } from "./view-helpers";

describe("buildViewExpressions", () => {
	it("prefers the localized cover, provider artwork, and authored artwork in gallery order", () => {
		expect(buildViewExpressions("movie").table.image).toMatchObject({
			type: "coalesce",
			values: [
				{
					type: "coalesce",
					values: [
						{ type: "conditional" },
						{
							type: "coalesce",
							values: [
								{
									type: "jsonPath",
									path: ["byPurpose", "cover"],
									expr: { field: "providerAssetPreview" },
								},
								{
									type: "jsonFirst",
									where: { right: { value: "cover" } },
									array: { expr: { path: ["images"] } },
								},
							],
						},
					],
				},
				{ path: ["first"], type: "jsonPath", expr: { field: "providerAssetPreview" } },
				{ type: "cast", expr: { type: "jsonPath", path: ["images", 0] } },
			],
		});
	});
});
