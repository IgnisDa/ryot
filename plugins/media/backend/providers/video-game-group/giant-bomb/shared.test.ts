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

describe("video-game-group.giant-bomb sandbox script", () => {
	it("orders franchise members and defaults missing names to Loading", () => {
		const host = makeHost(() =>
			httpSuccess({
				error: "OK",
				results: {
					name: "Zelda",
					deck: "Series.",
					description: "<p>d</p>",
					image: { original_url: "https://img/f.jpg" },
					site_detail_url: "https://www.giantbomb.com/zelda/",
					games: [
						{ name: "Zelda I", api_detail_url: "https://www.giantbomb.com/api/game/3030-1/" },
						{ api_detail_url: "https://www.giantbomb.com/api/game/3030-2/" },
					],
				},
			}),
		);

		return Effect.runPromise(
			runProviderTest("details", details, { externalId: "3025-1" }, host).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("Zelda");
					expect(result.relatedEntityGroups).toEqual([
						{
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "video-game-group-to-video-game",
							entities: [
								{
									name: "Zelda I",
									externalId: "3030-1",
									relationshipProperties: { order: 1 },
									providerSlug: "video-game.giant-bomb",
								},
								{
									name: "Loading...",
									externalId: "3030-2",
									relationshipProperties: { order: 2 },
									providerSlug: "video-game.giant-bomb",
								},
							],
						},
					]);
					expect(result.properties).toEqual({
						parts: 2,
						description: "Series\\.\n\nd",
						sourceUrl: "https://www.giantbomb.com/zelda/",
						images: [{ type: "remote", purpose: "cover", url: "https://img/f.jpg" }],
					});
				}),
			),
		);
	});
});
