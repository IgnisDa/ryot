import { asArray, asRecord, numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import type { YTMusic } from "@ryot-io/plugin-backend-sdk/youtubei";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { MediaSandboxError } from "../failures";
import { searchNames } from "../search-item";
import {
	getBestThumbnailUrl,
	replayYoutubeSearch,
	type YoutubeActions,
	youtubeSearchItem,
} from "./youtube";

export type TrackQueueClient = { music: { getUpNext: (videoId: string) => Promise<unknown> } };

export type MusicSearchClient = {
	music: { search: (query: string, filters: { type: MusicSearchType }) => Promise<unknown> };
};

export type AlbumClient = YoutubeActions & {
	music: {
		getAlbum: (albumId: string) => Promise<unknown>;
		getPlaylist: (
			playlistId: string,
		) => Promise<Pick<YTMusic.Playlist, "page" | "items" | "has_continuation">>;
	};
};

export type ArtistClient = YoutubeActions & {
	music: {
		getArtist: (artistId: string) => Promise<unknown>;
		getPlaylist: (
			playlistId: string,
		) => Promise<
			Pick<YTMusic.Playlist, "getContinuation" | "has_continuation"> & {
				readonly items: readonly YTMusic.Playlist["items"][number][];
			}
		>;
	};
};

type MusicSearchType = "song" | "album" | "artist";

const searchItems = Effect.fn(function* (response: unknown) {
	const contents = asRecord(response)?.["contents"];
	if (contents === undefined) {
		return yield* new MediaSandboxError({ message: "YouTube Music search is missing contents" });
	}
	const nodes = Array.isArray(contents)
		? asArray(contents).flatMap((shelf) => {
				const entries = asRecord(shelf)?.["contents"];
				return asArray(entries);
			})
		: asRecord(contents)?.["contents"];
	if (!Array.isArray(nodes)) {
		return yield* new MediaSandboxError({ message: "YouTube Music search has malformed contents" });
	}
	return nodes.flatMap((node) => {
		const record = asRecord(node);
		return youtubeSearchItem({
			externalId: stringValue(record?.["id"]),
			imageUrl: getBestThumbnailUrl(record?.["thumbnail"]),
			title:
				stringValue(record?.["name"]) ??
				stringValue(record?.["title"]) ??
				stringValue(asRecord(record?.["title"])?.["text"]),
			metadata: [
				...searchNames(
					asArray(record?.["artists"]).map((entry) => stringValue(asRecord(entry)?.["name"])),
				),
				numberValue(record?.["year"]),
			],
		});
	});
});

export const searchYoutubeMusic = (
	client: MusicSearchClient,
	query: string,
	type: MusicSearchType,
	pageSize: number,
	page: number,
) =>
	replayYoutubeSearch({
		page,
		pageSize,
		itemsOf: searchItems,
		search: () => client.music.search(query, { type }),
	});

export const coerceTrimmed = (value: unknown) =>
	typeof value === "string" ? value.trim() : String(value).trim();
