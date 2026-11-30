import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-app/plugin-backend-sdk/testing";

import details, { manifest as detailsManifest } from "./details.sandbox";
import search, { manifest as searchManifest } from "./search.sandbox";
import { manifest } from "./shared";

type SpotifyMusicHost = Pick<
	ScriptHost,
	"httpCall" | "getCachedValue" | "setCachedValue" | "getPluginConfig"
>;
const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });
type Route = { body: unknown; match: (url: string) => boolean };
const makeHost = (routes: readonly Route[], overrides: Partial<SpotifyMusicHost> = {}) =>
	defineSandboxTestHost(manifest, {
		setCachedValue: () => Effect.succeed(null),
		getCachedValue: () => Effect.succeed("cached-token"),
		getPluginConfig: ({ required: keys = [] }) =>
			Effect.succeed(
				Object.fromEntries(keys.map((key) => [key, key.endsWith("Secret") ? "secret" : "id"])),
			),
		httpCall: (_method, url) => {
			const route = routes.find((candidate) => candidate.match(url));
			return route ? httpSuccess(route.body) : Effect.fail({ message: `no route: ${url}` });
		},
		...overrides,
	});
const execution = { metadata: {}, sandboxScriptId: "script_test" };
describe("music.spotify sandbox script", () => {
	it("declares a script for each operation", () => {
		expect([
			[searchManifest.slug, search.operation],
			[detailsManifest.slug, details.operation],
		]).toEqual([
			["music.spotify.search", "search"],
			["music.spotify.details", "details"],
		]);
	});

	it("maps track search hits, drops entries without an id, and reuses the cached token", () => {
		let tokenPosts = 0;
		const searchBody = {
			tracks: {
				total: 2,
				items: [
					{
						id: "t1",
						name: "Track One",
						album: {
							release_date: "2020-05-01",
							images: [
								{ width: 64, height: 64, url: "https://img/small.jpg" },
								{ width: 640, height: 640, url: "https://img/big.jpg" },
							],
						},
					},
					{ name: "No Id" },
				],
			},
		};
		const host = makeHost([], {
			httpCall: (_method, url) => {
				if (new URL(url).hostname === "accounts.spotify.com") {
					tokenPosts += 1;
					return httpSuccess({ access_token: "unexpected" });
				}
				return url.includes("/search")
					? httpSuccess(searchBody)
					: Effect.fail({ message: `no route: ${url}` });
			},
		});
		return Effect.runPromise(
			runSandboxTestScript(search, { page: 1, pageSize: 20, query: "track" }, host, execution).pipe(
				Effect.map((result) => {
					expect(tokenPosts).toBe(0);
					expect(result.items).toEqual([
						{
							metadata: [2020],
							externalId: "t1",
							title: "Track One",
							imageUrl: "https://img/big.jpg",
						},
					]);
					expect(result.details).toEqual({ totalItems: 2, nextPage: null });
					return undefined;
				}),
			),
		);
	});

	it("groups artists and the album, and maps track scalar properties", () => {
		const host = makeHost([
			{
				match: (url) => url.includes("/tracks/"),
				body: {
					id: "t1",
					explicit: true,
					popularity: 73,
					name: "The Track",
					duration_ms: 215000,
					external_urls: { spotify: "https://open.spotify.com/track/t1" },
					artists: [
						{ id: "a1", name: "First Artist" },
						{ id: "a2", name: "Second Artist" },
					],
					album: {
						id: "al1",
						name: "The Album",
						release_date: "2019-03-15",
						images: [{ width: 300, height: 300, url: "https://img/cover.jpg" }],
					},
				},
			},
		]);
		return Effect.runPromise(
			runSandboxTestScript(details, { externalId: "t1" }, host, execution).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("The Track");
					expect(result.relatedEntityGroups).toEqual([
						{
							direction: "incoming",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "person-to-music",
							entities: [
								{
									externalId: "a1",
									name: "First Artist",
									providerSlug: "person.spotify",
									relationshipProperties: { roles: [], roleCodes: ["artist"] },
								},
								{
									externalId: "a2",
									name: "Second Artist",
									providerSlug: "person.spotify",
									relationshipProperties: { roles: [], roleCodes: ["artist"] },
								},
							],
						},
						{
							direction: "incoming",
							synchronization: "additive",
							relationshipSchemaSlug: "music-group-to-music",
							coverage: {
								status: "source-limited",
								reason:
									"Spotify track metadata identifies one album, not every album containing this recording",
							},
							entities: [
								{
									name: "The Album",
									externalId: "al1",
									providerSlug: "music-group.spotify",
									relationshipProperties: { roles: ["Member"] },
								},
							],
						},
						{
							entities: [],
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "music-to-genre",
						},
					]);
					expect(result.properties).toEqual({
						isNsfw: true,
						duration: 215,
						publishYear: 2019,
						providerRating: 73,
						byVariousArtists: true,
						publishDate: "2019-03-15",
						sourceUrl: "https://open.spotify.com/track/t1",
					});
					expect(result.assets).toMatchObject([
						{ type: "remote", purpose: "cover", url: "https://img/cover.jpg" },
					]);
					return undefined;
				}),
			),
		);
	});

	it("uses a fixed page size of 10 for track search regardless of pageSize input", () => {
		const searchUrls: string[] = [];
		const host = makeHost([], {
			httpCall: (_method, url) => {
				searchUrls.push(url);
				return httpSuccess({ tracks: { total: 0, items: [] } });
			},
		});
		return Effect.runPromise(
			runSandboxTestScript(search, { page: 2, pageSize: 20, query: "track" }, host, execution).pipe(
				Effect.map((result) => {
					expect(searchUrls).toEqual([
						"https://api.spotify.com/v1/search?type=track&q=track&offset=10&limit=10",
					]);
					expect(result.details).toEqual({ totalItems: 0, nextPage: null });
					return undefined;
				}),
			),
		);
	});

	it("requests a fresh token on a cache miss and caches it with the computed ttl", () => {
		const cacheWrites: Array<readonly [string, unknown, number]> = [];
		const host = makeHost([{ body: { tracks: {} }, match: (url) => url.includes("/search") }], {
			getCachedValue: () => Effect.succeed(null),
			setCachedValue: (key, value, ttl) => {
				cacheWrites.push([key, value, ttl]);
				return Effect.succeed(null);
			},
			httpCall: (_method, url) => {
				const requestUrl = new URL(url);
				if (requestUrl.host === "accounts.spotify.com") {
					expect(requestUrl.pathname).toBe("/api/token");
					return httpSuccess({ expires_in: 3600, access_token: "fresh-token" });
				}
				expect(requestUrl.host).toBe("api.spotify.com");
				expect(requestUrl.pathname).toBe("/v1/search");
				return httpSuccess({ tracks: { total: 0, items: [] } });
			},
		});
		return Effect.runPromise(
			runSandboxTestScript(search, { page: 1, pageSize: 20, query: "track" }, host, execution).pipe(
				Effect.map((result) => {
					expect(cacheWrites).toEqual([["spotify_access_token", "fresh-token", 3300]]);
					expect(result.items).toEqual([]);
					return undefined;
				}),
			),
		);
	});
});
