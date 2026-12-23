import type {
	ProviderDetailsInput,
	ProviderSearchInput,
} from "@ryot-io/plugin-backend-sdk/provider";
import { asRecord, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { DateTime, Effect } from "@ryot-io/plugin-kit/effect";

import { MediaSandboxError } from "../../../lib/failures";
import { parsePublishYear } from "../../../lib/parse-publish-year";
import { normalizePlainDescription } from "../../../lib/plain-description";
import type { UnknownRecord } from "../../../lib/records";
import { remoteImages } from "../../../lib/remote-images";
import { mediaTranslationResult } from "../../../lib/translation-result";
import {
	clockSeconds,
	getBestThumbnailUrl,
	isYoutubeHost,
	linkedUrl,
	requestYoutube,
	searchYoutube,
	type YoutubeActions,
	youtubeCreatorCredit,
	youtubeLinkPage,
	youtubeLockupVideo,
	youtubePageSections,
	youtubeSearchItem,
	youtubeSectionItems,
} from "../../../lib/vendors/youtube";

type ChannelClient = YoutubeActions & {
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
	const url = linkedUrl(link);
	if (url === null || !isYoutubeHost(url.hostname)) {
		return null;
	}
	const id = CHANNEL_PATH.exec(url.pathname)?.[1];
	if (id !== undefined) {
		return CHANNEL_ID.test(id) ? { id } : null;
	}
	const named = NAMED_CHANNEL_PATH.exec(url.pathname)?.[0];
	return named === undefined ? null : { address: `https://www.youtube.com${named}` };
};

const readChannel = (client: YoutubeActions, externalId: string) =>
	requestYoutube(client, "/browse", { browseId: externalId }).pipe(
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

const existingChannel = (client: YoutubeActions, externalId: string) =>
	readChannel(client, externalId).pipe(
		Effect.filterOrFail(
			(channel) => channel !== null,
			() => new MediaSandboxError({ message: `YouTube channel not found: ${externalId}` }),
		),
	);

const resolveChannelId = (client: YoutubeActions, address: string) =>
	requestYoutube(client, "/navigation/resolve_url", { url: address }).pipe(
		Effect.map((response) =>
			stringValue(asRecord(asRecord(response?.["endpoint"])?.["browseEndpoint"])?.["browseId"]),
		),
		Effect.catchIf(
			(error) => error.message.includes("status code 404"),
			() => Effect.succeed(null),
		),
	);

const searchItem = (channel: null | UnknownRecord) => {
	const author = asRecord(channel?.["author"]);
	const handle = stringValue(asRecord(channel?.["subscriber_count"])?.["text"]);
	return youtubeSearchItem({
		title: stringValue(author?.["name"]),
		externalId: stringValue(channel?.["id"]),
		imageUrl: getBestThumbnailUrl(author?.["thumbnails"]),
		metadata: [handle?.startsWith("@") === true ? handle : null],
	});
};

export const buildChannelSearch = Effect.fn(function* (
	client: ChannelClient,
	input: Pick<ProviderSearchInput, "page" | "query" | "pageSize">,
) {
	const linked = linkedChannel(input.query);
	if (linked === null) {
		return yield* searchYoutube(
			input,
			() => client.search(input.query, { type: "channel" }),
			searchItem,
		);
	}
	const externalId = linked.id ?? (yield* resolveChannelId(client, linked.address));
	const channel = externalId === null ? null : yield* readChannel(client, externalId);
	return youtubeLinkPage(
		channel === null
			? []
			: youtubeSearchItem({ externalId, title: channel.name, imageUrl: channel.imageUrl }),
	);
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
	return { publishDate: date, publishYear: parsePublishYear(date) };
};

/**
 * The latest uploads, up to a hundred, from the channel's own playlist of them, which has no Shorts
 * or live streams. A channel without uploads has no such playlist.
 */
const uploads = Effect.fn(function* (
	client: YoutubeActions,
	externalId: string,
	creatorName: string,
) {
	const now = yield* DateTime.now;
	const page = yield* requestYoutube(client, "/browse", {
		browseId: `VLUULF${externalId.slice(2)}`,
	});
	return {
		direction: "outgoing" as const,
		synchronization: "additive" as const,
		coverage: { status: "complete" as const },
		relationshipSchemaSlug: youtubeCreatorCredit.relationshipSchemaSlug,
		entities: (youtubePageSections(page) ?? [])
			.flatMap(youtubeSectionItems)
			.flatMap((item) => youtubeLockupVideo(item) ?? [])
			.map(({ name, length, details, externalId: videoId }) => ({
				name,
				externalId: videoId,
				providerSlug: "video.youtube",
				relationshipProperties: youtubeCreatorCredit.relationshipProperties,
				properties: {
					creatorName,
					...publishedAround(details, now),
					...(length === null ? {} : { duration: clockSeconds(length) }),
				},
			})),
	};
});

export const buildChannelDetails = Effect.fn(function* (
	client: YoutubeActions,
	{ level, externalId }: Pick<ProviderDetailsInput, "level" | "externalId">,
) {
	const { name, imageUrl, description } = yield* existingChannel(client, externalId);
	return {
		name,
		relatedEntityGroups: level === "base" ? [] : [yield* uploads(client, externalId, name)],
		properties: {
			description,
			alternateNames: [],
			images: remoteImages([imageUrl, "profile", externalId]),
			sourceUrl: `https://www.youtube.com/channel/${externalId}`,
		},
	};
});

export const buildChannelTranslate = (client: YoutubeActions, externalId: string) =>
	existingChannel(client, externalId).pipe(
		Effect.map(({ name, description }) => mediaTranslationResult(name, description, null)),
	);
