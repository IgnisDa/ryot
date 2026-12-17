import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";

import provider from "./provider.sandbox";

type MyAnimeListMangaHost = Pick<ScriptHost, "httpCall" | "getPluginConfig" | "getUserSettings">;
const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });
const makeHost = (httpCall: MyAnimeListMangaHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, {
		httpCall,
		getUserSettings: () => Effect.succeed({ allowNsfw: false }),
		getPluginConfig: ({ required: keys = [] }) =>
			Effect.succeed(Object.fromEntries(keys.map((key) => [key, "client-id"]))),
	});
const execution = { metadata: {}, sandboxScriptId: "script_test" };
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

	it("translates from the manga's alternative titles", () => {
		const urls: string[] = [];
		const host = makeHost((_method, url) => {
			urls.push(url);
			return httpSuccess({
				id: 2,
				title: "Berserk",
				alternative_titles: { ja: "ベルセルク", synonyms: [], en: "Berserk" },
			});
		});
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("translate", provider.operations.translate),
				{
					language: "ja",
					properties: {},
					externalId: "2",
					name: "Berserk",
					entitySchemaSlug: "manga",
				},
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result).toEqual({ name: "ベルセルク" });
					expect(urls).toEqual([
						"https://api.myanimelist.net/v2/manga/2?fields=alternative_titles",
					]);
					return undefined;
				}),
			),
		);
	});
});
