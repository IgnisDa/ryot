import { describe, expect, it } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";

import {
	httpSuccess,
	makeProviderTestHost,
	providerConfig,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import provider from "./provider.sandbox";
import { details } from "./shared";

const makeHost = makeProviderTestHost(provider.manifest, {
	getPluginConfig: providerConfig("api-key"),
});

describe("company.giant-bomb sandbox script", () => {
	it("merges developer and publisher roles for the same game", () => {
		const host = makeHost(() =>
			httpSuccess({
				error: "OK",
				results: {
					deck: "Maker.",
					name: "Studio X",
					location_state: null,
					aliases: "StudioX\nSX",
					location_city: "Kyoto",
					location_country: "Japan",
					date_founded: "1995-03-01",
					description: "<p>desc</p>",
					website: "https://studiox.com",
					image: { original_url: "https://img/c.jpg" },
					site_detail_url: "https://www.giantbomb.com/studiox/",
					published_games: [{ guid: "3030-1", name: "Game One" }],
					developed_games: [
						{ guid: "3030-1", name: "Game One", api_detail_url: "https://x/api/game/3030-1/" },
					],
				},
			}),
		);

		return runProviderTest("details", details, { externalId: "4010-1" }, host).pipe(
			Effect.map((result) => {
				expect(result.name).toBe("Studio X");
				expect(result.relatedEntityGroups).toEqual([
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "company-to-video-game",
						entities: [
							{
								name: "Game One",
								externalId: "3030-1",
								providerSlug: "video-game.giant-bomb",
								relationshipProperties: { roles: [], roleCodes: ["developer", "publisher"] },
							},
						],
					},
				]);
				expect(result.properties).toEqual({
					foundedYear: 1995,
					headquarters: "Kyoto, Japan",
					website: "https://studiox.com",
					description: "Maker\\.\n\ndesc",
					alternateNames: ["StudioX", "SX"],
					sourceUrl: "https://www.giantbomb.com/studiox/",
					images: [{ type: "remote", purpose: "logo", url: "https://img/c.jpg" }],
				});
				return undefined;
			}),
			Effect.runPromise,
		);
	});
});
