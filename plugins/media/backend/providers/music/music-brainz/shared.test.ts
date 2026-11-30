import { describe, expect, it } from "bun:test";

import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-app/plugin-backend-sdk/testing";

import details, { manifest as detailsManifest } from "./details.sandbox";
import search, { manifest as searchManifest } from "./search.sandbox";
import { manifest } from "./shared";

const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });
const httpFailure = () => Effect.fail({ message: "not found" });
const makeHost = (route: (url: string) => unknown) =>
	defineSandboxTestHost(manifest, {
		httpCall: (_method: string, url: string) => {
			const body = route(url);
			return body === null ? httpFailure() : httpSuccess(body);
		},
	});
const execution = { metadata: {}, sandboxScriptId: "script_test" };
describe("music.music-brainz sandbox script", () => {
	it("declares a script for each operation", () => {
		expect([
			[searchManifest.slug, search.operation],
			[detailsManifest.slug, details.operation],
		]).toEqual([
			["music.music-brainz.search", "search"],
			["music.music-brainz.details", "details"],
		]);
	});
	it("maps recording search hits and drops entries missing an id", () => {
		const host = makeHost((url) => {
			const requestUrl = new URL(url);
			expect(requestUrl.host).toBe("musicbrainz.org");
			expect(requestUrl.pathname).toBe("/ws/2/recording");
			return {
				count: 2,
				recordings: [
					{ id: "r1", title: "Song One", "first-release-date": "2001-05-01" },
					{ id: "", title: "Skip Empty" },
					{ title: "No Id" },
				],
			};
		});
		return Effect.runPromise(
			runSandboxTestScript(search, { page: 1, pageSize: 20, query: "song" }, host, execution).pipe(
				Effect.map((result) => {
					expect(result.items).toEqual([{ metadata: [2001], externalId: "r1", title: "Song One" }]);
					expect(result.details).toEqual({ totalItems: 2, nextPage: null });
					return undefined;
				}),
			),
		);
	});
	it("groups artists and release-groups, computes duration and byVariousArtists", () => {
		const host = makeHost((url) => {
			if (new URL(url).hostname === "coverartarchive.org") {
				return null;
			}
			return {
				length: 245000,
				title: "Song One",
				"first-release-date": "2001",
				"artist-credit": [
					{ artist: { id: "a1", name: "Artist One" } },
					{ artist: { id: "a2", name: "Artist Two" } },
				],
				releases: [
					{ id: "rel1", "release-group": { id: "g1", title: "Album One" } },
					{ id: "rel2", "release-group": { id: "g1", title: "Album One" } },
				],
			};
		});
		return Effect.runPromise(
			runSandboxTestScript(details, { externalId: "r1" }, host, execution).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("Song One");
					expect(result.relatedEntityGroups).toEqual([
						{
							direction: "incoming",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "person-to-music",
							entities: [
								{
									externalId: "a1",
									name: "Artist One",
									providerSlug: "person.music-brainz",
									relationshipProperties: { roles: [], roleCodes: ["artist"] },
								},
								{
									externalId: "a2",
									name: "Artist Two",
									providerSlug: "person.music-brainz",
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
									"MusicBrainz recording lookups include at most 25 linked releases, not a complete release-group inventory",
							},
							entities: [
								{
									externalId: "g1",
									name: "Album One",
									providerSlug: "music-group.music-brainz",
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
						duration: 245,
						publishYear: 2001,
						byVariousArtists: true,
						sourceUrl: "https://musicbrainz.org/recording/r1",
					});
					expect(result.assets).toMatchObject([]);
					return undefined;
				}),
			),
		);
	});
});
