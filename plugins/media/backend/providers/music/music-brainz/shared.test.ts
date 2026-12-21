import { describe, expect, it } from "bun:test";

import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";

import provider from "./provider.sandbox";

const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });
const httpFailure = () => Effect.fail({ message: "not found" });
const makeHost = (route: (url: string) => unknown) =>
	defineSandboxTestHost(provider.manifest, {
		httpCall: (_method: string, url: string) => {
			const body = route(url);
			return body === null ? httpFailure() : httpSuccess(body);
		},
	});
const execution = { metadata: {}, sandboxScriptId: "script_test" };
describe("music.music-brainz sandbox script", () => {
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
			runSandboxTestScript(
				providerTestOperation("details", provider.operations.details),
				{ externalId: "r1" },
				host,
				execution,
			).pipe(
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
