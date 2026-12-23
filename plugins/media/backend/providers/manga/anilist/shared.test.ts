import { describe, expect, it } from "bun:test";

import { graphqlTestResponse } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";

import {
	makeProviderTestHost,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import { mediaFailureMessage } from "../../../lib/error-message";
import { anilistQueries } from "../../../lib/vendors/anilist";
import { anilistTitle, mangaDetailsMedia } from "../../../lib/vendors/anilist.test-support";
import provider from "./provider.sandbox";

const makeHost = makeProviderTestHost(provider.manifest, {
	getUserSettings: () => Effect.succeed({ allowNsfw: false }),
});
describe("manga.anilist sandbox script", () => {
	it("keeps recommendations as related entities", () => {
		const host = makeHost(() =>
			graphqlTestResponse(anilistQueries.mangaDetails, {
				Media: mangaDetailsMedia({
					recommendations: {
						nodes: [
							{ mediaRecommendation: { id: 2, type: "ANIME", title: anilistTitle("Anime Pick") } },
							{ mediaRecommendation: { id: 3, type: "MANGA", title: anilistTitle("Manga Pick") } },
						],
					},
				}),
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
								{ externalId: "2", name: "Anime Pick", providerSlug: "anime.anilist" },
								{ externalId: "3", name: "Manga Pick", providerSlug: "manga.anilist" },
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
					return undefined;
				}),
			),
		);
	});
	it("maps volumes and chapters, and rejects non-manga media", () => {
		const mangaHost = makeHost(() =>
			graphqlTestResponse(anilistQueries.mangaDetails, {
				Media: mangaDetailsMedia({
					id: 4,
					volumes: 10,
					chapters: 90,
					averageScore: 71,
					status: "RELEASING",
					recommendations: null,
					title: anilistTitle("Long Runner"),
					startDate: { day: null, year: 2018, month: null },
					description: 'Story <span class="markdown_spoiler"><strong>ending</strong></span>',
				}),
			}),
		);
		return Effect.runPromise(
			runProviderTest("details", provider.operations.details, { externalId: "4" }, mangaHost).pipe(
				Effect.flatMap((result) => {
					expect(result.properties).toMatchObject({
						volumes: 10,
						chapters: 90,
						publishYear: 2018,
						productionStatus: "Releasing",
						description: "Story :spoiler[**ending**]",
						sourceUrl: "https://anilist.co/manga/4/Long%20Runner",
					});
					const animeHost = makeHost(() =>
						graphqlTestResponse(anilistQueries.mangaDetails, {
							Media: mangaDetailsMedia({ type: "ANIME" }),
						}),
					);
					return runProviderTest(
						"details",
						provider.operations.details,
						{ externalId: "4" },
						animeHost,
					).pipe(
						Effect.flip,
						Effect.map((error) =>
							expect(mediaFailureMessage(error)).toContain("AniList media is not a manga entry"),
						),
					);
				}),
			),
		);
	});
});
