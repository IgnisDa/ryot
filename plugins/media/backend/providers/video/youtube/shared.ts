import type {
	ProviderDetailsInput,
	ProviderSearchInput,
} from "@ryot-io/plugin-backend-sdk/provider";
import { asArray, asRecord, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { MediaSandboxError } from "../../../lib/failures";
import { mediaGenreGroups } from "../../../lib/media-genres";
import { parsePublishYear } from "../../../lib/parse-publish-year";
import { normalizePlainDescription } from "../../../lib/plain-description";
import type { UnknownRecord } from "../../../lib/records";
import { remoteImages } from "../../../lib/remote-images";
import { mediaTranslationResult } from "../../../lib/translation-result";
import {
	getBestThumbnailUrl,
	isYoutubeHost,
	linkedUrl,
	requestYoutube,
	searchYoutube,
	type YoutubeActions,
	youtubeCreatorCredit,
	youtubeLinkPage,
	youtubeLockupVideo,
	youtubeSearchItem,
} from "../../../lib/vendors/youtube";
import { describedChapters } from "./chapters";

type VideoClient = YoutubeActions & {
	readonly search: (query: string, filters: { readonly type: "video" }) => Promise<unknown>;
};

const VIDEO_ID = /^[\w-]{11}$/;
const VIDEO_PATH = /^\/(?:embed|live|shorts|v)\/([^/]+)/;

const videoIdIn = (url: URL) => {
	const host = url.hostname.toLowerCase();
	if (host === "youtu.be") {
		return url.pathname.slice(1);
	}
	return isYoutubeHost(host)
		? (VIDEO_PATH.exec(url.pathname)?.[1] ?? url.searchParams.get("v"))
		: null;
};

/** The video a pasted link points to, or null when the text is something to search for. */
export const linkedVideoId = (text: string) => {
	const url = linkedUrl(text);
	const id = url === null ? null : videoIdIn(url);
	return id !== null && VIDEO_ID.test(id) ? id : null;
};

/** The channel a video is on, as its creator. */
const videoCreator = ({ video }: NonNullable<Video>) => {
	const name = stringValue(video["author"]);
	const externalId = stringValue(video["channelId"]);
	return {
		direction: "incoming" as const,
		synchronization: "authoritative" as const,
		coverage: { status: "complete" as const },
		relationshipSchemaSlug: youtubeCreatorCredit.relationshipSchemaSlug,
		entities:
			name === null || externalId === null
				? []
				: [
						{
							name,
							externalId,
							providerSlug: "person.youtube",
							relationshipProperties: youtubeCreatorCredit.relationshipProperties,
						},
					],
	};
};

const videoUrl = (externalId: string) => `https://www.youtube.com/watch?v=${externalId}`;

const readVideo = Effect.fn(function* (client: YoutubeActions, externalId: string) {
	const player = yield* requestYoutube(client, "/player", { videoId: externalId });
	const video = asRecord(player?.["videoDetails"]);
	const title = stringValue(video?.["title"]);
	return video === null || title === null
		? null
		: {
				title,
				video,
				listing: asRecord(asRecord(player?.["microformat"])?.["playerMicroformatRenderer"]),
			};
});

type Video = Effect.Success<ReturnType<typeof readVideo>>;

const existingVideo = (client: YoutubeActions, externalId: string) =>
	readVideo(client, externalId).pipe(
		Effect.filterOrFail(
			(video): video is NonNullable<Video> => video !== null,
			() => new MediaSandboxError({ message: `YouTube video not found: ${externalId}` }),
		),
	);

const wholeNumber = (value: unknown) => {
	const text = stringValue(value);
	const number = Number(text);
	return text !== null && Number.isSafeInteger(number) && number >= 0 ? number : null;
};

const durationSeconds = ({ video, listing }: NonNullable<Video>) => {
	if (asRecord(listing?.["liveBroadcastDetails"])?.["isLiveNow"] === true) {
		return null;
	}
	const seconds = wholeNumber(video["lengthSeconds"]);
	return seconds === 0 ? null : seconds;
};

/** How long a video is and whether YouTube shows it as a Short, or null when it is gone. */
export const readVideoFormat = (client: YoutubeActions, externalId: string) =>
	readVideo(client, externalId).pipe(
		Effect.map(
			(video) =>
				video && {
					duration: durationSeconds(video),
					isShort: video.listing?.["isShortsEligible"] === true,
				},
		),
	);

/** What YouTube Music plays as a podcast rather than a song. */
const PODCAST = "MUSIC_VIDEO_TYPE_PODCAST_EPISODE";

/** A video's title and whether YouTube Music plays it as a song, or null when it is gone. */
export const readSavedVideo = (client: YoutubeActions, externalId: string) =>
	requestYoutube(client, "/player", { videoId: externalId }, "YTMUSIC").pipe(
		Effect.map((player) => {
			const video = asRecord(player?.["videoDetails"]);
			const title = stringValue(video?.["title"]);
			const musicType = stringValue(video?.["musicVideoType"]);
			return title === null ? null : { title, isSong: musicType !== null && musicType !== PODCAST };
		}),
	);

const thumbnailUrl = ({ video, listing }: NonNullable<Video>) =>
	getBestThumbnailUrl(
		[video, listing].flatMap((source) => asArray(asRecord(source?.["thumbnail"])?.["thumbnails"])),
	);

const publishDate = (listing: null | UnknownRecord) =>
	/^\d{4}-\d{2}-\d{2}/.exec(stringValue(listing?.["publishDate"]) ?? "")?.[0] ?? null;

const searchItem = (video: null | UnknownRecord) =>
	youtubeSearchItem({
		externalId: stringValue(video?.["video_id"]),
		imageUrl: getBestThumbnailUrl(video?.["thumbnails"]),
		title: stringValue(asRecord(video?.["title"])?.["text"]),
		metadata: [
			stringValue(asRecord(video?.["author"])?.["name"]),
			stringValue(asRecord(video?.["length_text"])?.["text"]),
		],
	});

export const buildVideoSearch = (
	client: VideoClient,
	input: Pick<ProviderSearchInput, "page" | "query" | "pageSize">,
) => {
	const externalId = linkedVideoId(input.query);
	return externalId === null
		? searchYoutube(input, () => client.search(input.query, { type: "video" }), searchItem)
		: readVideo(client, externalId).pipe(
				Effect.map((video) =>
					youtubeLinkPage(
						video === null
							? []
							: youtubeSearchItem({
									externalId,
									title: video.title,
									imageUrl: thumbnailUrl(video),
									metadata: [stringValue(video.video["author"])],
								}),
					),
				),
			);
};

const relatedVideos = Effect.fn(function* (client: YoutubeActions, externalId: string) {
	const response = yield* requestYoutube(client, "/next", { videoId: externalId });
	const page = asRecord(response?.["contents"]);
	const listing = asRecord(asRecord(page?.["twoColumnWatchNextResults"])?.["secondaryResults"]);
	const results = asRecord(listing?.["secondaryResults"])?.["results"];
	return {
		direction: "outgoing" as const,
		synchronization: "authoritative" as const,
		relationshipSchemaSlug: "media-suggestion",
		coverage: Array.isArray(results)
			? { status: "complete" as const }
			: { status: "source-limited" as const, reason: "YouTube listed no related videos" },
		entities: asArray(results)
			.flatMap((result) => youtubeLockupVideo(result) ?? [])
			.map(({ name, externalId: id }) => ({ name, externalId: id, providerSlug: "video.youtube" })),
	};
});

export const buildVideoDetails = (
	client: YoutubeActions,
	{ level, externalId }: Pick<ProviderDetailsInput, "level" | "externalId">,
) =>
	Effect.all([
		existingVideo(client, externalId),
		level === "base" ? Effect.succeed([]) : Effect.map(relatedVideos(client, externalId), Array.of),
	]).pipe(
		Effect.map(([video, suggestions]) => {
			const date = publishDate(video.listing);
			const category = stringValue(video.listing?.["category"]);
			return {
				name: video.title,
				relatedEntityGroups: [
					videoCreator(video),
					...mediaGenreGroups("video", category === null ? [] : [category]),
					...suggestions,
				],
				properties: {
					publishDate: date,
					sourceUrl: videoUrl(externalId),
					duration: durationSeconds(video),
					publishYear: parsePublishYear(date),
					creatorName: stringValue(video.video["author"]),
					viewCount: wholeNumber(video.video["viewCount"]),
					likeCount: wholeNumber(video.listing?.["likeCount"]),
					images: remoteImages([thumbnailUrl(video), "cover", externalId]),
					description: normalizePlainDescription(video.video["shortDescription"]),
					tags: asArray(video.video["keywords"]).flatMap((tag) => stringValue(tag) ?? []),
					chapters: describedChapters(stringValue(video.video["shortDescription"]) ?? "").map(
						({ name, startSeconds }) => ({
							name,
							startSeconds,
							url: `${videoUrl(externalId)}&t=${startSeconds}s`,
						}),
					),
				},
			};
		}),
	);

export const buildVideoTranslate = (client: YoutubeActions, externalId: string) =>
	existingVideo(client, externalId).pipe(
		Effect.map((video) =>
			mediaTranslationResult(
				video.title,
				normalizePlainDescription(video.video["shortDescription"]),
				null,
			),
		),
	);
