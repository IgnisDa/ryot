import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";
import { asArray, asRecord, numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { DateTime, Effect, Option } from "@ryot-io/plugin-kit/effect";

import { MediaSandboxError } from "../../../lib/failures";
import { mediaGenreGroups } from "../../../lib/media-genres";
import { trimmedString } from "../../../lib/records";
import { createRoleAccumulator } from "../../../lib/role-accumulator";
import { searchItem, searchNames } from "../../../lib/search-item";
import { searchWithYear } from "../../../lib/search-year";
import {
	getFirstImage,
	getImagesSortedBySize,
	SPOTIFY_SEARCH_PAGE_SIZE,
	spotifyGet,
} from "../../../lib/vendors/spotify";

const getPublishYear = (releaseDate: unknown) => {
	const value = stringValue(releaseDate);
	if (!value) {
		return null;
	}
	const parsed = DateTime.make(value);
	if (Option.isNone(parsed)) {
		return null;
	}
	const year = DateTime.getPartUtc(parsed.value, "year");
	return year > 0 ? year : null;
};

const getPublishDate = (releaseDate: unknown) => {
	const value = stringValue(releaseDate);
	if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
		return null;
	}
	return value;
};

export const search = defineProviderOperation("search", (input, host) =>
	searchWithYear(input, ({ page, year, query }) => {
		const offset = (page - 1) * SPOTIFY_SEARCH_PAGE_SIZE;
		return spotifyGet(host, "/search", {
			type: "track",
			offset: String(offset),
			limit: String(SPOTIFY_SEARCH_PAGE_SIZE),
			q: year === null ? query : `${query} year:${year}`,
		}).pipe(
			Effect.map((dataValue) => {
				const tracks = asRecord(asRecord(dataValue)?.["tracks"]);
				const totalItems = numberValue(tracks?.["total"]) ?? 0;
				const trackItems = asArray(tracks?.["items"]);
				const items = trackItems.flatMap((track) => {
					const record = asRecord(track);
					const externalId = stringValue(record?.["id"]);
					if (!externalId) {
						return [];
					}
					const title = stringValue(record?.["name"]) ?? externalId;
					const album = asRecord(record?.["album"]);
					const publishYear = album ? getPublishYear(album["release_date"]) : null;
					const imageUrl = album ? getFirstImage(album["images"]) : null;
					return [
						searchItem({
							title,
							imageUrl,
							externalId,
							metadata: [
								...searchNames(
									asArray(record?.["artists"]).map((entry) =>
										stringValue(asRecord(entry)?.["name"]),
									),
								),
								publishYear,
							],
						}),
					];
				});
				return {
					items,
					details: {
						totalItems,
						nextPage: offset + trackItems.length < totalItems ? page + 1 : null,
					},
				};
			}),
		);
	}),
);

export const details = defineProviderOperation("details", (input, host) =>
	Effect.gen(function* () {
		const trackValue = yield* spotifyGet(host, `/tracks/${encodeURIComponent(input.externalId)}`);
		const track = asRecord(trackValue);
		const title = stringValue(track?.["name"]);
		if (!title) {
			return yield* new MediaSandboxError({ message: "Spotify track is missing name" });
		}

		const artists = asArray(track?.["artists"]);
		const byVariousArtists = artists.length === 0 ? null : artists.length > 1;

		const accumulator = createRoleAccumulator();
		for (const artist of artists) {
			const artistRecord = asRecord(artist);
			const artistId = stringValue(artistRecord?.["id"]);
			if (!artistId) {
				continue;
			}
			accumulator.add({
				externalId: artistId,
				providerSlug: "person.spotify",
				name: trimmedString(artistRecord?.["name"]),
				relationshipProperties: { roles: [], roleCodes: ["artist"] },
			});
		}

		const album = asRecord(track?.["album"]);
		const albumId = stringValue(album?.["id"]);
		const albumName = stringValue(album?.["name"]);
		if (album && albumId && albumName) {
			accumulator.add({
				name: albumName,
				externalId: albumId,
				providerSlug: "music-group.spotify",
				relationshipProperties: { roles: ["Member"] },
			});
		}

		const publishYear = album ? getPublishYear(album["release_date"]) : null;
		const durationMs = numberValue(track?.["duration_ms"]);
		const duration = durationMs === null ? null : Math.trunc(durationMs / 1000);
		const popularity = numberValue(track?.["popularity"]);
		const explicit = track?.["explicit"];
		const explicitLanguage = typeof explicit === "boolean" ? explicit : null;
		const sourceUrl = stringValue(asRecord(track?.["external_urls"])?.["spotify"]);

		return {
			name: title,
			properties: {
				duration,
				sourceUrl,
				publishYear,
				explicitLanguage,
				byVariousArtists,
				providerRating: popularity,
				publishDate: album ? getPublishDate(album["release_date"]) : null,
				images: getImagesSortedBySize(album?.["images"]).map((url) => ({
					url,
					type: "remote" as const,
					purpose: "cover" as const,
				})),
			},
			relatedEntityGroups: [
				{
					direction: "incoming" as const,
					synchronization: "authoritative" as const,
					relationshipSchemaSlug: "person-to-music",
					entities: accumulator.entities.filter(
						(entity) => entity.providerSlug === "person.spotify",
					),
					coverage:
						Array.isArray(track?.["artists"]) &&
						artists.every((artist) => stringValue(asRecord(artist)?.["id"]))
							? { status: "complete" as const }
							: {
									status: "source-limited" as const,
									reason: "Spotify track response did not include complete artist credits",
								},
				},
				{
					direction: "incoming" as const,
					synchronization: "additive" as const,
					relationshipSchemaSlug: "music-group-to-music",
					entities: accumulator.entities.filter(
						(entity) => entity.providerSlug === "music-group.spotify",
					),
					coverage: {
						status: "source-limited" as const,
						reason:
							"Spotify track metadata identifies one album, not every album containing this recording",
					},
				},
				...mediaGenreGroups("music", []),
			],
		};
	}),
);
