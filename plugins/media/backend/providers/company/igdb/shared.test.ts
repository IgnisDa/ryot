import { describe, expect, it } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";

import {
	httpSuccess,
	makeIgdbTestHost,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import provider from "./provider.sandbox";
import { details } from "./shared";

const makeHost = makeIgdbTestHost(provider.manifest, true);

describe("company.igdb sandbox script", () => {
	it("groups developed and published games, merging duplicate roles", () => {
		const host = makeHost({
			httpCall: (_method, url) => {
				if (url.startsWith("https://id.twitch.tv/oauth2/token")) {
					return httpSuccess({ access_token: "unexpected" });
				}
				return httpSuccess([
					{
						id: 7,
						name: "Studio",
						start_date: 1262304000,
						description: "A studio.",
						logo: { image_id: "logo1" },
						published: [{ id: 10, name: "Alpha" }],
						websites: [{ url: "https://studio.example" }],
						developed: [
							{ id: 10, name: "Alpha" },
							{ id: 11, name: "Beta" },
						],
					},
				]);
			},
		});

		return runProviderTest("details", details, { externalId: "7" }, host).pipe(
			Effect.map((result) => {
				expect(result.name).toBe("Studio");
				expect(result.relatedEntityGroups).toEqual([
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "company-to-video-game",
						entities: [
							{
								name: "Alpha",
								externalId: "10",
								providerSlug: "video-game.igdb",
								relationshipProperties: { roles: [], roleCodes: ["developer", "publisher"] },
							},
							{
								name: "Beta",
								externalId: "11",
								providerSlug: "video-game.igdb",
								relationshipProperties: { roles: [], roleCodes: ["developer"] },
							},
						],
					},
				]);
				expect(result.properties).toEqual({
					foundedYear: 2010,
					alternateNames: [],
					description: "A studio\\.",
					website: "https://studio.example",
					sourceUrl: "https://www.igdb.com/companies/7",
					images: [
						{
							type: "remote",
							purpose: "logo",
							url: "https://images.igdb.com/igdb/image/upload/t_logo_med_2x/logo1.jpg",
							largeUrl: "https://images.igdb.com/igdb/image/upload/t_logo_med_2x/logo1.jpg",
							thumbnailUrl: "https://images.igdb.com/igdb/image/upload/t_logo_med/logo1.jpg",
						},
					],
				});
				return undefined;
			}),
			Effect.runPromise,
		);
	});
});
