import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-app/plugin-backend-sdk/testing";

import { mediaFailureMessage } from "../../../lib/error-message";
import provider from "./provider.sandbox";

type AnilistMangaHost = Pick<ScriptHost, "httpCall" | "getUserSettings">;
const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });
const makeHost = (httpCall: AnilistMangaHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, {
		httpCall,
		getUserSettings: () => Effect.succeed({ allowNsfw: false }),
	});
const execution = { metadata: {}, sandboxScriptId: "script_test" };
describe("manga.anilist sandbox script", () => {
	it("keeps recommendations as related entities", () => {
		const host = makeHost(() =>
			httpSuccess({
				data: {
					Media: {
						id: 1,
						genres: [],
						type: "MANGA",
						isAdult: false,
						averageScore: 80,
						bannerImage: null,
						description: null,
						status: "FINISHED",
						startDate: { year: 2020 },
						title: { english: "Source" },
						coverImage: { extraLarge: null },
						recommendations: {
							nodes: [
								{ mediaRecommendation: { id: 2, type: "ANIME", title: { english: "Anime Pick" } } },
								{ mediaRecommendation: { id: 3, type: "MANGA", title: { english: "Manga Pick" } } },
							],
						},
					},
				},
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "1" },
				host,
				execution,
			).pipe(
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
	it("truncates volumes, keeps raw chapters, and rejects non-manga media", () => {
		const mangaHost = makeHost(() =>
			httpSuccess({
				data: {
					Media: {
						id: 4,
						genres: [],
						type: "MANGA",
						volumes: 10.9,
						isAdult: false,
						chapters: 90.5,
						averageScore: 71,
						bannerImage: null,
						status: "RELEASING",
						recommendations: null,
						startDate: { year: 2018 },
						coverImage: { extraLarge: null },
						title: { english: "Long Runner" },
						description: 'Story <span class="markdown_spoiler"><strong>ending</strong></span>',
					},
				},
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "4" },
				mangaHost,
				execution,
			).pipe(
				Effect.flatMap((result) => {
					expect(result.properties).toMatchObject({
						volumes: 10,
						chapters: 90.5,
						publishYear: 2018,
						productionStatus: "Releasing",
						description: "Story :spoiler[**ending**]",
						sourceUrl: "https://anilist.co/manga/4/Long%20Runner",
					});
					const animeHost = makeHost(() =>
						httpSuccess({ data: { Media: { id: 4, type: "ANIME", title: { english: "X" } } } }),
					);
					return runSandboxTestScript(
						providerTestOperation("details", provider.operations.details),
						{ externalId: "4" },
						animeHost,
						execution,
					).pipe(
						Effect.flip,
						Effect.map((error) =>
							expect(mediaFailureMessage(error)).toContain("Anilist media is not a manga entry"),
						),
					);
				}),
			),
		);
	});
});
