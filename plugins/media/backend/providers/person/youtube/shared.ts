import type {
	ProviderDetailsInput,
	ProviderSearchInput,
} from "@ryot-io/plugin-backend-sdk/provider";
import { asArray, asRecord, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import type { Innertube } from "@ryot-io/plugin-backend-sdk/youtubei";
import { DateTime, Effect } from "@ryot-io/plugin-kit/effect";

import { MediaSandboxError } from "../../../lib/failures";
import { normalizePlainDescription } from "../../../lib/plain-description";
import { mediaTranslationResult } from "../../../lib/translation-result";
import {
	clockSeconds,
	getBestThumbnailUrl,
	isYoutubeHost,
	replayYoutubeSearch,
	tryYoutube,
	youtubeLockupVideo,
} from "../../../lib/vendors/youtube";

type BrowseClient = { readonly actions: Pick<Innertube["actions"], "execute"> };

type ChannelClient = BrowseClient & {
	readonly search: (query: string, filters: { readonly type: "channel" }) => Promise<unknown>;
};

const CHANNEL_ID = /^UC[\w-]{22}$/;
const HANDLE = /^@[^\s/?#]+$/;
const CHANNEL_PATH = /^\/channel\/([^/]+)/;
const NAMED_CHANNEL_PATH = /^\/(?:@[^/]+|(?:c|user)\/[^/]+)/;
const AGE = /(\d+) (second|minute|hour|day|week|month|year)s? ago/;

/** The channel a pasted link or @handle points to: its ID, or an address YouTube resolves to one. */
export const linkedChannel = (text: string) => {
	const link = text.trim();
	if (HANDLE.test(link)) {
		return { address: `https://www.youtube.com/${link}` };
	}
	const address = link.includes("://") ? link : `https://${link}`;
	if (/\s/.test(link) || !URL.canParse(address)) {
		return null;
	}
	const url = new URL(address);
	if (!isYoutubeHost(url.hostname)) {
		return null;
	}
	const id = CHANNEL_PATH.exec(url.pathname)?.[1];
	if (id !== undefined) {
		return CHANNEL_ID.test(id) ? { id } : null;
	}
	const named = NAMED_CHANNEL_PATH.exec(url.pathname)?.[0];
	return named === undefined ? null : { address: `https://www.youtube.com${named}` };
};

const browse = (client: BrowseClient, browseId: string) =>
	tryYoutube(() =>
		client.actions.execute("/browse", { browseId, parse: false, client: "WEB" }),
	).pipe(Effect.map((response) => asRecord(asRecord(response)?.["data"])));

const readChannel = (client: BrowseClient, externalId: string) =>
	browse(client, externalId).pipe(
		Effect.map((page) => {
			const channel = asRecord(asRecord(page?.["metadata"])?.["channelMetadataRenderer"]);
			const name = stringValue(channel?.["title"]);
			return name === null
				? null
				: {
						name,
						description: normalizePlainDescription(channel?.["description"]),
						imageUrl: getBestThumbnailUrl(asRecord(channel?.["avatar"])?.["thumbnails"]),
					};
		}),
	);

const existingChannel = (client: BrowseClient, externalId: string) =>
	readChannel(client, externalId).pipe(
		Effect.filterOrFail(
			(channel) => channel !== null,
			() => new MediaSandboxError({ message: `YouTube channel not found: ${externalId}` }),
		),
	);

const resolveChannelId = (client: BrowseClient, address: string) =>
	tryYoutube(() =>
		client.actions.execute("/navigation/resolve_url", { url: address, parse: false }),
	).pipe(
		Effect.map((response) => {
			const endpoint = asRecord(asRecord(asRecord(response)?.["data"])?.["endpoint"]);
			return stringValue(asRecord(endpoint?.["browseEndpoint"])?.["browseId"]);
		}),
		Effect.catchIf(
			(error) => error.message.includes("status code 404"),
			() => Effect.succeed(null),
		),
	);

const searchItems = Effect.fn(function* (response: unknown) {
	const results = asRecord(response)?.["results"];
	if (!Array.isArray(results)) {
		return yield* new MediaSandboxError({ message: "YouTube search is missing results" });
	}
	return results.flatMap((node) => {
		const channel = asRecord(node);
		const author = asRecord(channel?.["author"]);
		const title = stringValue(author?.["name"]);
		const externalId = stringValue(channel?.["id"]);
		const imageUrl = getBestThumbnailUrl(author?.["thumbnails"]);
		const handle = stringValue(asRecord(channel?.["subscriber_count"])?.["text"]);
		return title === null || externalId === null
			? []
			: [
					{
						title,
						externalId,
						...(imageUrl === null ? {} : { imageUrl }),
						...(handle?.startsWith("@") === true ? { metadata: [handle] as const } : {}),
					},
				];
	});
});

export const buildChannelSearch = Effect.fn(function* (
	client: ChannelClient,
	input: Pick<ProviderSearchInput, "page" | "query" | "pageSize">,
) {
	const linked = linkedChannel(input.query);
	if (linked === null) {
		return yield* replayYoutubeSearch({
			page: input.page,
			itemsOf: searchItems,
			pageSize: input.pageSize,
			search: () => client.search(input.query, { type: "channel" }),
		});
	}
	const externalId = linked.id ?? (yield* resolveChannelId(client, linked.address));
	const channel = externalId === null ? null : yield* readChannel(client, externalId);
	const items =
		channel === null || externalId === null
			? []
			: [
					{
						externalId,
						title: channel.name,
						...(channel.imageUrl === null ? {} : { imageUrl: channel.imageUrl }),
					},
				];
	return { items, details: { nextPage: null, totalItems: items.length } };
});

/** The day YouTube's rounded age, such as "3 weeks ago", points to. */
const publishedAround = (details: readonly string[], now: DateTime.DateTime) => {
	const age = details.map((detail) => AGE.exec(detail)).find((match) => match !== null);
	if (age === undefined) {
		return null;
	}
	const amount = Number(age[1]);
	const unit = age[2];
	const date = DateTime.formatIsoDateUtc(DateTime.subtract(now, { [`${unit}s`]: amount }));
	return { publishDate: date, publishYear: Number(date.slice(0, 4)) };
};

/**
 * The latest uploads, up to a hundred, from the channel's own playlist of them, which has no Shorts
 * or live streams. A channel without uploads has no such playlist.
 */
const uploads = Effect.fn(function* (
	client: BrowseClient,
	externalId: string,
	creatorName: string,
) {
	const now = yield* DateTime.now;
	const page = asRecord(
		asRecord((yield* browse(client, `VLUULF${externalId.slice(2)}`))?.["contents"])?.[
			"twoColumnBrowseResultsRenderer"
		],
	);
	const tab = asRecord(asRecord(asArray(page?.["tabs"])[0])?.["tabRenderer"]);
	const sections = asRecord(asRecord(tab?.["content"])?.["sectionListRenderer"])?.["contents"];
	return {
		direction: "outgoing" as const,
		synchronization: "additive" as const,
		coverage: { status: "complete" as const },
		relationshipSchemaSlug: "person-to-video",
		entities: asArray(sections)
			.flatMap((section) =>
				asArray(asRecord(asRecord(section)?.["itemSectionRenderer"])?.["contents"]),
			)
			.flatMap((item) => youtubeLockupVideo(item) ?? [])
			.map(({ name, length, details, externalId: videoId }) => ({
				name,
				externalId: videoId,
				providerSlug: "video.youtube",
				relationshipProperties: { roles: [], roleCodes: ["creator"] },
				properties: {
					creatorName,
					...publishedAround(details, now),
					...(length === null ? {} : { duration: clockSeconds(length) }),
				},
			})),
	};
});

export const buildChannelDetails = Effect.fn(function* (
	client: BrowseClient,
	{ level, externalId }: Pick<ProviderDetailsInput, "level" | "externalId">,
) {
	const { name, imageUrl, description } = yield* existingChannel(client, externalId);
	return {
		name,
		relatedEntityGroups: level === "base" ? [] : [yield* uploads(client, externalId, name)],
		properties: {
			description,
			alternateNames: [],
			sourceUrl: `https://www.youtube.com/channel/${externalId}`,
			images:
				imageUrl === null
					? []
					: [
							{
								url: imageUrl,
								sourceId: externalId,
								type: "remote" as const,
								purpose: "profile" as const,
							},
						],
		},
	};
});

export const buildChannelTranslate = (client: BrowseClient, externalId: string) =>
	existingChannel(client, externalId).pipe(
		Effect.map(({ name, description }) => mediaTranslationResult(name, description, null)),
	);
