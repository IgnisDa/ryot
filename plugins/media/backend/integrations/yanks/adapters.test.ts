import { describe, expect } from "bun:test";

import type { JsonValue } from "@ryot-io/contract/schema/json";
import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { genericImportChunkSchema } from "@ryot-io/plugin-backend-sdk/imports";
import { defineSandboxTestHost } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { objectContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import {
	execution,
	hostFailure,
	hostSuccess,
	httpSuccess,
	integrationRecord,
} from "../../../tests/backend/automations/automation-test-utils";
import { createMediaImportChunk } from "../../imports/chunks";
import type { MediaImportFailure, MediaIntegrationAdapterResult } from "../../imports/schemas";
import { runIntegrationTestScript } from "../artifacts.test-support";
import komgaDefinition, { mangaRef as extractMangaRef } from "./komga.sandbox";
import plexDefinition from "./plex.sandbox";

const komgaManifest = komgaDefinition.manifest;
const plexManifest = plexDefinition.manifest;

const failure = Symbol("failure");
type Route = JsonValue | typeof failure;
type EntityGroup = MediaIntegrationAdapterResult["entityGroups"][number];
type HttpCall = Pick<
	ScriptHost,
	"httpCall" | "getCachedValue" | "setCachedValue" | "getPluginConfig" | "getCurrentIntegration"
>["httpCall"];

const routeKey = (url: string) => {
	const parsed = new URL(url);
	return `${parsed.pathname}${parsed.search}`;
};

const httpCall =
	(routes: Record<string, Route>): HttpCall =>
	(_method, url) => {
		const response = routes[routeKey(url)];
		return response === failure || response === undefined
			? hostFailure("request failed")
			: httpSuccess(response);
	};

const libraries = (entries: Array<Record<string, JsonValue>>) => ({
	MediaContainer: { Directory: entries },
});

const metadata = (items: Array<Record<string, JsonValue>>) => ({
	MediaContainer: { Metadata: items },
});

const expectDistinctChunkFailureIds = Effect.fnUntraced(function* (
	failures: ReadonlyArray<MediaImportFailure>,
) {
	const ids = failures.map(({ operationId }) => operationId);
	expect(new Set(ids).size).toBe(ids.length);
	yield* Schema.decodeEffect(genericImportChunkSchema)(
		createMediaImportChunk({
			failures,
			shortVideos: [],
			entityGroups: [],
			recordedCopies: [],
			populationResults: [],
		}),
	);
});

const runPlex = (routes: Record<string, Route>, syncCopies = false) =>
	Effect.runPromise(
		runIntegrationTestScript(
			plexDefinition,
			{},
			defineSandboxTestHost(plexManifest, {
				httpCall: httpCall(routes),
				getCurrentIntegration: () =>
					hostSuccess(
						integrationRecord({
							provider: "plex_yank",
							providerSpecifics: {
								token: "token",
								syncCopies: syncCopies,
								baseUrl: "http://plex.test:32400",
							},
						}),
					),
			}),
			execution,
		),
	);

describe("Plex yank", () => {
	it.live(
		"maps watched movies and per-episode show coverage by guid",
		() =>
			Effect.gen(function* () {
				const result = yield* Effect.promise(() =>
					runPlex({
						"/library/metadata/555/allLeaves": metadata([
							{ index: 3, key: "/e/1", title: "Ep1", parentIndex: 1, lastViewedAt: 1700000100 },
						]),
						"/library/sections": libraries([
							{ key: "1", type: "movie", title: "Movies" },
							{ key: "2", type: "show", title: "Shows" },
						]),
						"/library/sections/1/all?includeGuids=1": metadata([
							{
								key: "/m/1",
								type: "movie",
								title: "Arrival",
								lastViewedAt: 1700000000,
								Guid: [{ id: "tmdb://329865" }],
							},
						]),
						"/library/sections/2/all?includeGuids=1": metadata([
							{
								key: "/s/1",
								type: "show",
								ratingKey: "555",
								title: "Severance",
								lastViewedAt: 1700000000,
								Guid: [{ id: "tmdb://95396" }],
							},
						]),
					}),
				);
				expect(result.failures).toEqual([]);
				expect(result.entityGroups).toHaveLength(2);
				expect(result.entityGroups[0]).toMatchObject({
					events: [{ eventSchemaSlug: "complete" }],
					entityRef: {
						externalId: "329865",
						entitySchemaSlug: "movie",
						providerSlug: "movie.tmdb",
					},
				});
				expect(result.entityGroups[1]).toMatchObject({
					entityRef: { externalId: "95396", entitySchemaSlug: "show", providerSlug: "show.tmdb" },
					events: [
						{
							eventSchemaSlug: "progress",
							properties: { progressPercent: 100 },
							unresolvedEpisode: { type: "show", seasonNumber: 1, episodeNumber: 3 },
						},
					],
				});
			}),
		testTimeout,
	);

	it.live(
		"gives consecutive failing library fetches and the next library's first item distinct rows",
		() =>
			Effect.gen(function* () {
				const result = yield* Effect.promise(() =>
					runPlex({
						"/library/sections/3/all?includeGuids=1": metadata([
							{ key: "/m/9", type: "movie", title: "No Ids", lastViewedAt: 1700000000 },
						]),
						"/library/sections": libraries([
							{ key: "1", type: "movie", title: "Movies" },
							{ key: "2", type: "movie", title: "Films" },
							{ key: "3", type: "movie", title: "Clips" },
						]),
					}),
				);
				expect(result.failures.map(({ itemIndex }) => itemIndex)).toEqual([0, 1, 2]);
				yield* expectDistinctChunkFailureIds(result.failures);
			}),
		testTimeout,
	);

	it.live(
		"returns owned movies and shows regardless of watch state",
		() =>
			Effect.gen(function* () {
				const result = yield* Effect.promise(() =>
					runPlex(
						{
							"/library/metadata/e1": metadata([
								{ title: "Pilot", Media: [{ id: "v1", width: 1920 }] },
							]),
							"/library/metadata/m1": metadata([
								{ title: "Movie", Media: [{ id: "v1" }, { id: "v2" }] },
							]),
							"/library/metadata/s1/allLeaves": metadata([
								{ index: 1, title: "Pilot", parentIndex: 1, ratingKey: "e1" },
							]),
							"/library/sections": libraries([
								{ key: "1", type: "movie", title: "Movies" },
								{ key: "2", type: "show", title: "Shows" },
							]),
							"/library/sections/1/all?includeGuids=1": metadata([
								{
									key: "/m/1",
									type: "movie",
									ratingKey: "m1",
									title: "Arrival",
									Guid: [{ id: "tmdb://329865" }],
								},
							]),
							"/library/sections/2/all?includeGuids=1": metadata([
								{
									key: "/s/1",
									type: "show",
									ratingKey: "s1",
									title: "Severance",
									Guid: [{ id: "tmdb://95396" }],
								},
							]),
						},
						true,
					),
				);
				const owned = result.entityGroups.filter((group: EntityGroup) => group.copies?.length);
				expect(owned).toHaveLength(2);
				expect(owned.map((group: EntityGroup) => group.entityRef)).toMatchObject([
					{ externalId: "329865", entitySchemaSlug: "movie" },
					{ externalId: "95396", entitySchemaSlug: "show" },
				]);
			}),
		testTimeout,
	);

	it.live(
		"falls back to an unresolved IMDb ref",
		() =>
			Effect.gen(function* () {
				const result = yield* Effect.promise(() =>
					runPlex({
						"/library/sections": libraries([{ key: "1", type: "movie", title: "Movies" }]),
						"/library/sections/1/all?includeGuids=1": metadata([
							{
								key: "/m/1",
								type: "movie",
								title: "Primer",
								lastViewedAt: 1700000000,
								Guid: [{ id: "imdb://tt0390384" }, { id: "tvdb://123" }],
							},
						]),
					}),
				);
				expect(result.entityGroups[0]?.entityRef).toEqual({
					kind: "unresolved",
					sourceLabel: "Primer",
					identifierType: "imdb",
					entitySchemaSlug: "movie",
					identifierValue: "tt0390384",
				});
			}),
		testTimeout,
	);
});

describe("Komga yank", () => {
	it("maps a MyAnimeList link to manga.myanimelist", () => {
		expect(
			extractMangaRef(
				[{ label: "MyAnimeList", url: "https://myanimelist.net/manga/2/Berserk" }],
				"Berserk",
			),
		).toMatchObject({ externalId: "2", providerSlug: "manga.myanimelist" });
	});

	it.live(
		"accepts null and unread progress while preserving ownership",
		() =>
			Effect.gen(function* () {
				const book = {
					id: "book1",
					readProgress: null,
					media: { pagesCount: 100 },
					metadata: {
						title: "Berserk",
						links: [{ label: "AniList", url: "https://anilist.co/manga/30002" }],
					},
				};
				const result = yield* runIntegrationTestScript(
					komgaDefinition,
					{},
					defineSandboxTestHost(komgaManifest, {
						httpCall: httpCall({
							"/api/v1/books/list?page=0&size=500": {
								totalPages: 1,
								content: [book, { ...book, id: "unread", readProgress: { page: 0 } }],
							},
						}),
						getCurrentIntegration: () =>
							hostSuccess(
								integrationRecord({
									provider: "komga",
									providerSpecifics: {
										apiKey: "key",
										syncCopies: true,
										baseUrl: "http://komga.test",
									},
								}),
							),
					}),
					execution,
				);
				expect(result.failures).toEqual([]);
				expect(result.entityGroups).toEqual<unknown>([
					objectContaining({ events: [], copies: [objectContaining({ source: "komga" })] }),
					objectContaining({ events: [], copies: [objectContaining({ source: "komga" })] }),
				]);
			}),
		testTimeout,
	);
});
