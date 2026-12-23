import type { ProviderSearchResultItem } from "@ryot-io/plugin-backend-sdk/provider";
import { asArray, asRecord, numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import type { Innertube, YTMusic } from "@ryot-io/plugin-backend-sdk/youtubei";
import { createYoutubeHistoryClient as createSdkYoutubeHistoryClient } from "@ryot-io/plugin-backend-sdk/youtubei";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { MediaSandboxError, toMediaSandboxError } from "../failures";
import { getBestThumbnailUrl, replayYoutubeSearch, type YoutubeHost } from "./youtube";

export type HistoryClient = { getHistory: () => Effect.Effect<unknown, MediaSandboxError> };

export type TrackQueueClient = { music: { getUpNext: (videoId: string) => Promise<unknown> } };

export type MusicSearchClient = {
	music: { search: (query: string, filters: { type: MusicSearchType }) => Promise<unknown> };
};

export type AlbumClient = {
	actions: Pick<Innertube["actions"], "execute">;
	music: {
		getAlbum: (albumId: string) => Promise<unknown>;
		getPlaylist: (
			playlistId: string,
		) => Promise<Pick<YTMusic.Playlist, "page" | "items" | "has_continuation">>;
	};
};

export type ArtistClient = {
	actions: Pick<Innertube["actions"], "execute">;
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
	return nodes.flatMap((node): ProviderSearchResultItem[] => {
		const record = asRecord(node);
		const externalId = stringValue(record?.["id"]);
		const title =
			stringValue(record?.["name"]) ??
			stringValue(record?.["title"]) ??
			stringValue(asRecord(record?.["title"])?.["text"]);
		if (!externalId || !title) {
			return [];
		}
		const imageUrl = getBestThumbnailUrl(record?.["thumbnail"]);
		const year = numberValue(record?.["year"]);
		return [
			{
				title,
				externalId,
				...(imageUrl ? { imageUrl } : {}),
				...(year === null ? {} : { metadata: [year] }),
			},
		];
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

export const createYoutubeHistoryClient = (
	host: YoutubeHost,
	authCookie: string,
	timezone: string,
) =>
	createSdkYoutubeHistoryClient(host, authCookie, timezone).pipe(
		Effect.mapBoth({
			onFailure: toMediaSandboxError,
			onSuccess: (client): HistoryClient => ({
				getHistory: () => client.getHistory().pipe(Effect.mapError(toMediaSandboxError)),
			}),
		}),
	);
