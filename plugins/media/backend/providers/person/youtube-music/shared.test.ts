import { describe, expect } from "bun:test";

import { configureApprovedDependencyRuntime } from "@ryot-io/plugin-backend-sdk/dependency-runtime";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { buildArtistDetails } from "./shared";

configureApprovedDependencyRuntime((operation) => operation());

describe("person.youtube-music sandbox script", () => {
	it.live(
		"classifies artist credits by item type rather than section titles",
		() =>
			Effect.gen(function* () {
				const client = {
					actions: {
						execute: (): Promise<never> => Promise.reject(new Error("Unexpected browse request")),
					},
					music: {
						getPlaylist: () => Promise.reject(new Error("Unexpected playlist request")),
						getArtist: () =>
							Promise.resolve({
								header: { title: { text: "The Artist" } },
								sections: [
									{
										title: { text: "Canciones" },
										contents: [{ id: "s1", item_type: "song", title: "Song One" }],
									},
									{
										header: { title: { text: "Álbumes" } },
										contents: [{ id: "al1", item_type: "album", title: { text: "Album One" } }],
									},
									{ contents: [{ id: "v1", item_type: "video", title: { text: "Video One" } }] },
								],
							}),
					},
				};

				const details = yield* buildArtistDetails(client, "artist-1");
				expect(
					details.relatedEntityGroups.map(({ entities, relationshipSchemaSlug }) => ({
						relationshipSchemaSlug,
						ids: entities.map(({ externalId }) => externalId),
					})),
				).toEqual([
					{ ids: ["s1", "v1"], relationshipSchemaSlug: "person-to-music" },
					{ ids: ["al1"], relationshipSchemaSlug: "person-to-music-group" },
				]);
			}),
		testTimeout,
	);

	it.live(
		"omits unsupported and incomplete items from artist discoveries",
		() =>
			Effect.gen(function* () {
				const details = yield* buildArtistDetails(
					{
						actions: {
							execute: (): Promise<never> => Promise.reject(new Error("Unexpected browse request")),
						},
						music: {
							getPlaylist: () => Promise.reject(new Error("Unexpected playlist request")),
							getArtist: () =>
								Promise.resolve({
									header: { title: { text: "The Artist" } },
									sections: [
										{
											title: { text: "Albums" },
											contents: [
												{ id: "other", item_type: "artist", title: { text: "Other Artist" } },
												{ id: "playlist", title: "Playlist", item_type: "playlist" },
												{ id: "endpoint", title: "Shuffle", item_type: "endpoint" },
												{ item_type: "album", title: { text: "No Id" } },
												{ id: "empty", item_type: "album", title: { text: " " } },
												{ id: "missing", item_type: "album" },
												{ id: " ", item_type: "song", title: "Blank Id" },
												{ id: "unknown", title: "Unknown Type" },
											],
										},
									],
								}),
						},
					},
					"artist-1",
				);
				expect(details.relatedEntityGroups).toEqual([
					{
						entities: [],
						direction: "outgoing",
						synchronization: "additive",
						relationshipSchemaSlug: "person-to-music",
						coverage: {
							status: "source-limited",
							reason: "Artist page exposes no complete inventory endpoint",
						},
					},
					{
						entities: [],
						direction: "outgoing",
						synchronization: "additive",
						relationshipSchemaSlug: "person-to-music-group",
						coverage: {
							status: "source-limited",
							reason: "Artist page exposes no complete inventory endpoint",
						},
					},
				]);
			}),
		testTimeout,
	);
});
