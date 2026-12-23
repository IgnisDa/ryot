import { asArray, asRecord, numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { DateTime, Effect } from "@ryot-io/plugin-kit/effect";
import type { TimeZone } from "@ryot-io/plugin-kit/schema";

import { MediaSandboxError } from "../../../lib/failures";
import { mediaGenreGroups } from "../../../lib/media-genres";
import type { UnknownRecord } from "../../../lib/records";
import { remoteImages } from "../../../lib/remote-images";
import { createRoleAccumulator } from "../../../lib/role-accumulator";
import {
	getThumbnailUrls,
	nodeTitle,
	tryYoutube,
	youtubePageSections,
	youtubeSectionItems,
} from "../../../lib/vendors/youtube";
import { type HistoryClient, requireSignedIn } from "../../../lib/vendors/youtube-history";
import {
	coerceTrimmed,
	type MusicSearchClient,
	searchYoutubeMusic,
	type TrackQueueClient,
} from "../../../lib/vendors/youtube-music";

const getTrackTitle = (track: null | UnknownRecord) => {
	const raw = asRecord(track?.["title"])?.["text"] ?? track?.["title"] ?? "";
	return coerceTrimmed(raw);
};

type SuggestionEntity = { name: string; externalId: string; providerSlug: string };

const collectSuggestions = (
	contents: readonly unknown[],
	externalId: string,
): SuggestionEntity[] => {
	const byKey = new Map<string, SuggestionEntity>();
	for (const item of contents) {
		const record = asRecord(item);
		const suggestionId = stringValue(record?.["video_id"]);
		if (!suggestionId || suggestionId === externalId) {
			continue;
		}
		const name = getTrackTitle(record);
		if (!name) {
			continue;
		}
		byKey.set(`music.youtube-music:${suggestionId}`, {
			name,
			externalId: suggestionId,
			providerSlug: "music.youtube-music",
		});
	}
	return [...byKey.values()];
};

export const buildTrackSearch = (
	client: MusicSearchClient,
	query: string,
	pageSize: number,
	page = 1,
) => searchYoutubeMusic(client, query, "song", pageSize, page);

export const buildTrackDetails = (client: TrackQueueClient, externalId: string) =>
	tryYoutube(() => client.music.getUpNext(externalId)).pipe(
		Effect.flatMap((queue) =>
			Effect.gen(function* () {
				const rawContents = asRecord(queue)?.["contents"];
				const contents = asArray(rawContents);
				const trackItem =
					contents.find((item) => asRecord(item)?.["video_id"] === externalId) ?? contents[0];
				const trackRecord = asRecord(trackItem);
				if (!trackRecord) {
					return yield* new MediaSandboxError({
						message: `YouTube Music track not found: ${externalId}`,
					});
				}
				const title = getTrackTitle(trackRecord);
				if (!title) {
					return yield* new MediaSandboxError({ message: "YouTube Music track is missing title" });
				}
				const duration = numberValue(asRecord(trackRecord["duration"])?.["seconds"]);
				const album = asRecord(trackRecord["album"]);
				const albumYear = album?.["year"];
				const publishYear = albumYear
					? Number.parseInt(coerceTrimmed(albumYear), 10) || null
					: null;
				const accumulator = createRoleAccumulator();
				const artists = trackRecord["artists"];
				if (!Array.isArray(artists)) {
					return yield* new MediaSandboxError({
						message: "YouTube Music track artists are malformed",
					});
				}
				for (const artist of artists) {
					const artistRecord = asRecord(artist);
					const artistId = stringValue(artistRecord?.["channel_id"]);
					if (!artistRecord || !artistId) {
						return yield* new MediaSandboxError({
							message: "YouTube Music track artist is malformed",
						});
					}
					accumulator.add({
						externalId: artistId,
						providerSlug: "person.youtube-music",
						name: stringValue(artistRecord["name"]) ?? "Loading...",
						relationshipProperties: { roles: [], roleCodes: ["artist"] },
					});
				}
				const artistCount = accumulator.entities.length;
				const byVariousArtists = artistCount === 0 ? null : artistCount > 1;
				const albumId = stringValue(album?.["id"]);
				const albumName = stringValue(album?.["name"]);
				if (album && albumId && albumName) {
					accumulator.add({
						name: albumName,
						externalId: albumId,
						providerSlug: "music-group.youtube-music",
						relationshipProperties: { roles: ["Member"] },
					});
				}
				const suggestions = collectSuggestions(contents, externalId);
				return {
					name: title,
					properties: {
						publishYear,
						byVariousArtists,
						duration: duration ?? null,
						sourceUrl: `https://music.youtube.com/watch?v=${externalId}`,
						images: remoteImages(
							...getThumbnailUrls(trackRecord["thumbnail"]).map((url) => [url, "cover"] as const),
						),
					},
					relatedEntityGroups: [
						{
							direction: "incoming" as const,
							coverage: { status: "complete" as const },
							synchronization: "authoritative" as const,
							relationshipSchemaSlug: "person-to-music",
							entities: accumulator.entities.filter(
								(entity) => entity.providerSlug === "person.youtube-music",
							),
						},
						{
							direction: "incoming" as const,
							synchronization: "additive" as const,
							coverage: { status: "complete" as const },
							relationshipSchemaSlug: "music-group-to-music",
							entities: accumulator.entities.filter(
								(entity) => entity.providerSlug === "music-group.youtube-music",
							),
						},
						{
							entities: suggestions,
							direction: "outgoing" as const,
							coverage: { status: "complete" as const },
							synchronization: "authoritative" as const,
							relationshipSchemaSlug: "media-suggestion",
						},
						...mediaGenreGroups("music", []),
					],
				};
			}),
		),
	);

export const buildTrackTranslate = (client: TrackQueueClient, externalId: string) =>
	tryYoutube(() => client.music.getUpNext(externalId)).pipe(
		Effect.flatMap((queue) =>
			Effect.gen(function* () {
				const rawContents = asRecord(queue)?.["contents"];
				const contents = asArray(rawContents);
				const trackRecord = asRecord(
					contents.find((item) => asRecord(item)?.["video_id"] === externalId),
				);
				if (!trackRecord) {
					return yield* new MediaSandboxError({
						message: `YouTube Music track not found: ${externalId}`,
					});
				}
				const name = getTrackTitle(trackRecord);
				return name ? { name } : {};
			}),
		),
	);

/** YouTube Music titles history sections with English dates such as "November 14, 2026". */
const providerMonths = [
	"january",
	"february",
	"march",
	"april",
	"may",
	"june",
	"july",
	"august",
	"september",
	"october",
	"november",
	"december",
] as const;

/** The songs played today, and the ID of every play listed whatever its day. */
export const buildHistory = Effect.fn(function* (
	client: Pick<HistoryClient, "getMusicHistory">,
	timezone: TimeZone,
	startedAt: string,
) {
	const { day, year, month } = DateTime.toParts(
		DateTime.makeZonedUnsafe(startedAt, { timeZone: timezone }),
	);
	const isTodayHeader = (title: string) => {
		const lower = title.toLowerCase();
		return lower === "today" || lower.includes(`${providerMonths[month - 1]} ${day}, ${year}`);
	};
	const sections = youtubePageSections(yield* client.getMusicHistory());
	if (sections === null) {
		return yield* new MediaSandboxError({ message: "Unrecognized YouTube Music history response" });
	}
	yield* requireSignedIn("YouTube Music", sections.flatMap(youtubeSectionItems));
	const shelves = sections
		.map((section) => asRecord(asRecord(section)?.["musicShelfRenderer"]))
		.filter((shelf) => shelf !== null);
	if (sections.length > 0 && shelves.length === 0) {
		return yield* new MediaSandboxError({ message: "Unrecognized YouTube Music history sections" });
	}
	const plays = shelves.flatMap((shelf) => {
		const today = isTodayHeader(nodeTitle(shelf["title"]));
		return asArray(shelf["contents"]).flatMap((node) => {
			const item = asRecord(asRecord(node)?.["musicResponsiveListItemRenderer"]);
			const videoId = stringValue(asRecord(item?.["playlistItemData"])?.["videoId"]);
			const column = asRecord(
				asRecord(asArray(item?.["flexColumns"])[0])?.["musicResponsiveListItemFlexColumnRenderer"],
			);
			return videoId === null ? [] : [{ today, videoId, title: nodeTitle(column?.["text"]) }];
		});
	});
	return {
		videoIds: plays.map(({ videoId }) => videoId),
		songs: plays.flatMap(({ today, title, videoId }) => (today ? [{ title, videoId }] : [])),
	};
});
