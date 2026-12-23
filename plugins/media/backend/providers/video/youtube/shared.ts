import type {
	ProviderDetailsInput,
	ProviderSearchInput,
	ProviderSearchResultItem,
} from "@ryot-io/plugin-backend-sdk/provider";
import { asArray, asRecord, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import type { Innertube } from "@ryot-io/plugin-backend-sdk/youtubei";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { MediaSandboxError } from "../../../lib/failures";
import { mediaGenreGroups } from "../../../lib/media-genres";
import { normalizePlainDescription } from "../../../lib/plain-description";
import type { UnknownRecord } from "../../../lib/records";
import { mediaTranslationResult } from "../../../lib/translation-result";
import {
	getBestThumbnailUrl,
	isYoutubeHost,
	replayYoutubeSearch,
	tryYoutube,
	youtubeLockupVideo,
} from "../../../lib/vendors/youtube";
import { describedChapters } from "./chapters";

type PlayerClient = { readonly actions: Pick<Innertube["actions"], "execute"> };

type VideoClient = PlayerClient & {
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
	const link = text.trim();
	const address = link.includes("://") ? link : `https://${link}`;
	if (/\s/.test(link) || !URL.canParse(address)) {
		return null;
	}
	const id = videoIdIn(new URL(address));
	return id !== null && VIDEO_ID.test(id) ? id : null;
};

/** The channel a video is on, as its creator. */
const videoCreator = ({ video }: NonNullable<Video>) => {
	const name = stringValue(video["author"]);
	const externalId = stringValue(video["channelId"]);
	return {
		direction: "incoming" as const,
		relationshipSchemaSlug: "person-to-video",
		synchronization: "authoritative" as const,
		coverage: { status: "complete" as const },
		entities:
			name === null || externalId === null
				? []
				: [
						{
							name,
							externalId,
							providerSlug: "person.youtube",
							relationshipProperties: { roles: [], roleCodes: ["creator"] },
						},
					],
	};
};

const videoUrl = (externalId: string) => `https://www.youtube.com/watch?v=${externalId}`;

const readVideo = Effect.fn(function* (client: PlayerClient, externalId: string) {
	const response = yield* tryYoutube(() =>
		client.actions.execute("/player", { parse: false, client: "WEB", videoId: externalId }),
	);
	const player = asRecord(asRecord(response)?.["data"]);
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

const existingVideo = (client: PlayerClient, externalId: string) =>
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

const thumbnailUrl = ({ video, listing }: NonNullable<Video>) =>
	getBestThumbnailUrl(
		[video, listing].flatMap((source) => asArray(asRecord(source?.["thumbnail"])?.["thumbnails"])),
	);

const publishDate = (listing: null | UnknownRecord) =>
	/^\d{4}-\d{2}-\d{2}/.exec(stringValue(listing?.["publishDate"]) ?? "")?.[0] ?? null;

const searchItem = (input: {
	readonly title: string;
	readonly externalId: string;
	readonly length: null | string;
	readonly creator: null | string;
	readonly imageUrl: null | string;
}): ProviderSearchResultItem => {
	const [first, ...rest] = [input.creator, input.length].filter((value) => value !== null);
	return {
		title: input.title,
		externalId: input.externalId,
		...(input.imageUrl === null ? {} : { imageUrl: input.imageUrl }),
		...(first === undefined ? {} : { metadata: [first, ...rest] }),
	};
};

const searchItems = Effect.fn(function* (response: unknown) {
	const results = asRecord(response)?.["results"];
	if (!Array.isArray(results)) {
		return yield* new MediaSandboxError({ message: "YouTube search is missing results" });
	}
	return results.flatMap((node) => {
		const video = asRecord(node);
		const externalId = stringValue(video?.["video_id"]);
		const title = stringValue(asRecord(video?.["title"])?.["text"]);
		return externalId === null || title === null
			? []
			: [
					searchItem({
						title,
						externalId,
						imageUrl: getBestThumbnailUrl(video?.["thumbnails"]),
						creator: stringValue(asRecord(video?.["author"])?.["name"]),
						length: stringValue(asRecord(video?.["length_text"])?.["text"]),
					}),
				];
	});
});

export const buildVideoSearch = (
	client: VideoClient,
	input: Pick<ProviderSearchInput, "page" | "query" | "pageSize">,
) => {
	const externalId = linkedVideoId(input.query);
	if (externalId === null) {
		return replayYoutubeSearch({
			page: input.page,
			itemsOf: searchItems,
			pageSize: input.pageSize,
			search: () => client.search(input.query, { type: "video" }),
		});
	}
	return readVideo(client, externalId).pipe(
		Effect.map((video) => {
			const items =
				video === null
					? []
					: [
							searchItem({
								externalId,
								length: null,
								title: video.title,
								imageUrl: thumbnailUrl(video),
								creator: stringValue(video.video["author"]),
							}),
						];
			return { items, details: { nextPage: null, totalItems: items.length } };
		}),
	);
};

const relatedVideos = Effect.fn(function* (client: PlayerClient, externalId: string) {
	const response = yield* tryYoutube(() =>
		client.actions.execute("/next", { parse: false, client: "WEB", videoId: externalId }),
	);
	const page = asRecord(asRecord(asRecord(response)?.["data"])?.["contents"]);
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
	client: PlayerClient,
	{ level, externalId }: Pick<ProviderDetailsInput, "level" | "externalId">,
) =>
	Effect.all([
		existingVideo(client, externalId),
		level === "base" ? Effect.succeed([]) : Effect.map(relatedVideos(client, externalId), Array.of),
	]).pipe(
		Effect.map(([video, suggestions]) => {
			const date = publishDate(video.listing);
			const image = thumbnailUrl(video);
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
					creatorName: stringValue(video.video["author"]),
					viewCount: wholeNumber(video.video["viewCount"]),
					likeCount: wholeNumber(video.listing?.["likeCount"]),
					publishYear: date === null ? null : Number(date.slice(0, 4)),
					description: normalizePlainDescription(video.video["shortDescription"]),
					tags: asArray(video.video["keywords"]).flatMap((tag) => stringValue(tag) ?? []),
					images:
						image === null
							? []
							: [
									{
										url: image,
										sourceId: externalId,
										type: "remote" as const,
										purpose: "cover" as const,
									},
								],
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

export const buildVideoTranslate = (client: PlayerClient, externalId: string) =>
	existingVideo(client, externalId).pipe(
		Effect.map((video) =>
			mediaTranslationResult(
				video.title,
				normalizePlainDescription(video.video["shortDescription"]),
				null,
			),
		),
	);
