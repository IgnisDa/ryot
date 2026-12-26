import { describe, expect, it } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";

import {
	httpSuccess,
	makeProviderTestHost,
	providerConfig,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import provider from "./provider.sandbox";

const makeHost = makeProviderTestHost(provider.manifest, {
	getPluginConfig: providerConfig("client-id"),
	getUserSettings: () => Effect.succeed({ allowNsfw: false }),
});
describe("manga.myanimelist sandbox script", () => {
	it("keeps MAL recommendations as related entities", () => {
		const host = makeHost(() =>
			httpSuccess({
				id: 1,
				mean: 8.1,
				genres: [],
				nsfw: "white",
				synopsis: null,
				title: "Source",
				num_volumes: 10,
				num_chapters: 90,
				main_picture: null,
				status: "finished",
				start_date: "2024-01-01",
				recommendations: [{ node: { id: 2, title: "Manga Pick" } }],
				related_anime: [{ node: { id: 3, title: "Related Anime" } }],
				related_manga: [{ node: { id: 4, title: "Related Manga" } }],
			}),
		);
		return Effect.runPromise(
			runProviderTest("details", provider.operations.details, { externalId: "1" }, host).pipe(
				Effect.map((result) => {
					expect(result.relatedEntityGroups).toEqual([
						{
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "media-suggestion",
							entities: [
								{ externalId: "3", name: "Related Anime", providerSlug: "anime.myanimelist" },
								{ externalId: "4", name: "Related Manga", providerSlug: "manga.myanimelist" },
								{ externalId: "2", name: "Manga Pick", providerSlug: "manga.myanimelist" },
							],
						},
						{
							entities: [],
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "manga-to-genre",
						},
					]);
					expect(result.properties).toMatchObject({
						volumes: 10,
						chapters: 90,
						providerRating: 81,
						sexualContent: false,
						productionStatus: "Finished",
						sourceUrl: "https://myanimelist.net/manga/1/Source",
					});
					return undefined;
				}),
			),
		);
	});
});
