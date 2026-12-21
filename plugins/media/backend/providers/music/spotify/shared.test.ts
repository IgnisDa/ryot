import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";

import provider from "./provider.sandbox";

type SpotifyMusicHost = Pick<
	ScriptHost,
	"httpCall" | "getCachedValue" | "setCachedValue" | "getPluginConfig"
>;
const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });
type Route = { body: unknown; match: (url: string) => boolean };
const makeHost = (routes: readonly Route[], overrides: Partial<SpotifyMusicHost> = {}) =>
	defineSandboxTestHost(provider.manifest, {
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
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 1, pageSize: 20, query: "track" },
				host,
				execution,
			).pipe(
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

	it("keeps complete artist credits and a single additive album membership", () => {
		const host = makeHost([
			{
				match: (url) => url.includes("/tracks/"),
				body: {
					id: "t1",
					name: "The Track",
					duration_ms: 215000,
					album: { id: "al1", name: "The Album" },
					artists: [
						{ id: "a1", name: "First Artist" },
						{ id: "a2", name: "Second Artist" },
					],
				},
			},
		]);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "t1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					const artists = result.relatedEntityGroups?.find(
						({ relationshipSchemaSlug }) => relationshipSchemaSlug === "person-to-music",
					);
					expect(artists).toMatchObject({
						direction: "incoming",
						synchronization: "authoritative",
						coverage: { status: "complete" },
					});
					expect(artists?.entities.map(({ externalId }) => externalId)).toEqual(["a1", "a2"]);
					const album = result.relatedEntityGroups?.find(
						({ relationshipSchemaSlug }) => relationshipSchemaSlug === "music-group-to-music",
					);
					expect(album).toMatchObject({
						direction: "incoming",
						synchronization: "additive",
						coverage: { status: "source-limited" },
					});
					expect(album?.entities.map(({ externalId }) => externalId)).toEqual(["al1"]);
					expect(result.properties).toMatchObject({ duration: 215 });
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
			runSandboxTestScript(
				providerTestOperation("search", provider.operations.search),
				{ page: 1, pageSize: 20, query: "track" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(cacheWrites).toEqual([["spotify_access_token", "fresh-token", 3300]]);
					expect(result.items).toEqual([]);
					return undefined;
				}),
			),
		);
	});
});
