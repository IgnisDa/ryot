import { describe, expect, it } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";

import {
	httpSuccess,
	makeIgdbTestHost,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import provider from "./provider.sandbox";
import { details } from "./shared";

const makeHost = makeIgdbTestHost(provider.manifest);

describe("video-game-group.igdb sandbox script", () => {
	it("requests a fresh token on a cache miss and maps collection search hits", () => {
		let tokenPosts = 0;
		const host = makeHost({
			httpCall: (_method, url) => {
				if (url.startsWith("https://id.twitch.tv/oauth2/token")) {
					tokenPosts += 1;
					return httpSuccess({ expires_in: 3600, token_type: "bearer", access_token: "token" });
				}
				return httpSuccess(
					[
						{
							id: 3,
							name: "The Saga",
							games: [
								{ id: 10, name: "One", cover: { image_id: "cov1" } },
								{ id: 11, name: "Two" },
							],
						},
					],
					{ "x-count": "1" },
				);
			},
		});

		return Effect.runPromise(
			runProviderTest(
				"search",
				provider.operations.search,
				{ page: 1, pageSize: 20, query: "saga" },
				host,
			).pipe(
				Effect.map((result) => {
					expect(tokenPosts).toBe(1);
					expect(result.items).toEqual([
						{
							metadata: [2],
							externalId: "3",
							title: "The Saga",
							imageUrl: "https://images.igdb.com/igdb/image/upload/t_cover_big/cov1.jpg",
						},
					]);
					expect(result.details).toEqual({ totalItems: 1, nextPage: null });
				}),
			),
		);
	});

	it("orders member games and drops version children", () => {
		const host = makeHost({
			httpCall: (_method, url) => {
				if (url.startsWith("https://id.twitch.tv/oauth2/token")) {
					return httpSuccess({ expires_in: 3600, token_type: "bearer", access_token: "token" });
				}
				return httpSuccess([
					{
						id: 3,
						name: "The Saga",
						games: [
							{ id: 10, name: "One" },
							{ id: 99, name: "One: GOTY", version_parent: 10 },
							{ id: 11, name: "Two" },
						],
					},
				]);
			},
		});

		return Effect.runPromise(
			runProviderTest("details", details, { externalId: "3" }, host).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("The Saga");
					expect(result.properties).toEqual({
						parts: 2,
						images: [],
						sourceUrl: "https://www.igdb.com/collection/the-saga",
					});
					expect(result.relatedEntityGroups).toEqual([
						{
							direction: "outgoing",
							coverage: { status: "complete" },
							synchronization: "authoritative",
							relationshipSchemaSlug: "video-game-group-to-video-game",
							entities: [
								{
									name: "One",
									externalId: "10",
									providerSlug: "video-game.igdb",
									relationshipProperties: { order: 1 },
								},
								{
									name: "Two",
									externalId: "11",
									providerSlug: "video-game.igdb",
									relationshipProperties: { order: 2 },
								},
							],
						},
					]);
				}),
			),
		);
	});
});
