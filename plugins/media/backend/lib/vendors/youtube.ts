import { withApprovedDependencyRuntime } from "@ryot-io/plugin-backend-sdk/dependency-runtime";
import type {
	ProviderSearchInput,
	ProviderSearchResultItem,
} from "@ryot-io/plugin-backend-sdk/provider";
import { asArray, asRecord, numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import type { Innertube, YoutubeiHost } from "@ryot-io/plugin-backend-sdk/youtubei";
import { createYoutubeClient as createSdkYoutubeClient } from "@ryot-io/plugin-backend-sdk/youtubei";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { MediaSandboxError, toMediaSandboxError } from "../failures";
import type { UnknownRecord } from "../records";

const MAXIMUM_REPLAY_PAGES = 40;

export type YoutubeHost = YoutubeiHost;

export const createYoutubeClient = (host: YoutubeHost, language?: string) =>
	createSdkYoutubeClient(host, language, {
		retrievePlayer: false,
		retrieveInnertubeConfig: false,
	}).pipe(Effect.mapError(toMediaSandboxError));

export const tryYoutube = <A>(tryCall: () => Promise<A>) =>
	Effect.tryPromise({
		catch: toMediaSandboxError,
		try: () => withApprovedDependencyRuntime(tryCall),
	});

export type YoutubeActions = { readonly actions: Pick<Innertube["actions"], "execute"> };

/** YouTube's own answer to a request its website, or the YouTube Music one, makes. */
export const requestYoutube = (
	client: YoutubeActions,
	endpoint: "/next" | "/browse" | "/player" | "/navigation/resolve_url",
	request: Readonly<Record<string, string>>,
	website: "WEB" | "YTMUSIC" = "WEB",
) =>
	tryYoutube(() =>
		client.actions.execute(endpoint, { ...request, parse: false, client: website }),
	).pipe(Effect.map((response) => asRecord(asRecord(response)?.["data"])));

/** The sections of a page's first tab, or null when the page is laid out in another way. */
export const youtubePageSections = (page: unknown): null | readonly unknown[] => {
	const contents = asRecord(asRecord(page)?.["contents"]);
	const layout = asRecord(
		contents?.["twoColumnBrowseResultsRenderer"] ?? contents?.["singleColumnBrowseResultsRenderer"],
	);
	const tab = asRecord(asRecord(asArray(layout?.["tabs"])[0])?.["tabRenderer"]);
	const sections = asRecord(asRecord(tab?.["content"])?.["sectionListRenderer"])?.["contents"];
	return Array.isArray(sections) ? sections : null;
};

export const youtubeSectionItems = (section: unknown) =>
	asArray(asRecord(asRecord(section)?.["itemSectionRenderer"])?.["contents"]);

type SearchPage = { has_continuation: boolean; getContinuation: () => Promise<unknown> };

const isSearchPage = (value: unknown): value is SearchPage =>
	typeof asRecord(value)?.["has_continuation"] === "boolean" &&
	typeof asRecord(value)?.["getContinuation"] === "function";

/** A search result without its missing parts, or nothing when it cannot be told apart. */
export const youtubeSearchItem = (input: {
	readonly title: null | string;
	readonly imageUrl: null | string;
	readonly externalId: null | string;
	readonly metadata?: ReadonlyArray<null | number | string>;
}): readonly ProviderSearchResultItem[] => {
	const { title, imageUrl, externalId } = input;
	const [first, ...rest] = (input.metadata ?? []).filter((value) => value !== null);
	return title === null || externalId === null
		? []
		: [
				{
					title,
					externalId,
					...(imageUrl === null ? {} : { imageUrl }),
					...(first === undefined ? {} : { metadata: [first, ...rest] }),
				},
			];
};

/** The search page for a pasted link: what it points to, or nothing. */
export const youtubeLinkPage = (items: readonly ProviderSearchResultItem[]) => ({
	items: [...items],
	details: { nextPage: null, totalItems: items.length },
});

export const searchYoutube = (
	{ page, pageSize }: Pick<ProviderSearchInput, "page" | "pageSize">,
	search: () => Promise<unknown>,
	itemOf: (result: null | UnknownRecord) => readonly ProviderSearchResultItem[],
) =>
	replayYoutubeSearch({
		page,
		search,
		pageSize,
		itemsOf: (response) => {
			const results = asRecord(response)?.["results"];
			return Array.isArray(results)
				? Effect.succeed(results.flatMap((result) => itemOf(asRecord(result))))
				: Effect.fail(new MediaSandboxError({ message: "YouTube search is missing results" }));
		},
	});

/** Replays continuation pages up to the numbered page, since YouTube pages by token only. */
export const replayYoutubeSearch = Effect.fn(function* (input: {
	readonly page: number;
	readonly pageSize: number;
	readonly search: () => Promise<unknown>;
	readonly itemsOf: (
		response: unknown,
	) => Effect.Effect<readonly ProviderSearchResultItem[], MediaSandboxError>;
}) {
	const end = input.page * input.pageSize;
	const start = end - input.pageSize;
	let response = yield* tryYoutube(input.search);
	const items = new Map<string, ProviderSearchResultItem>();
	for (let replay = 0; ; replay += 1) {
		for (const item of yield* input.itemsOf(response)) {
			items.set(item.externalId, item);
		}
		const hasMore = isSearchPage(response) && response.has_continuation;
		if (items.size >= end || !hasMore) {
			return {
				items: [...items.values()].slice(start, end),
				...(!hasMore
					? {
							details: {
								totalItems: items.size,
								nextPage: items.size > end ? input.page + 1 : null,
							},
						}
					: { details: { nextPage: input.page + 1 } }),
			};
		}
		if (replay + 1 >= MAXIMUM_REPLAY_PAGES) {
			return yield* new MediaSandboxError({
				message: "YouTube search exceeds the bounded page replay budget",
			});
		}
		if (!isSearchPage(response)) {
			return yield* new MediaSandboxError({
				message: "YouTube search continuation is unavailable",
			});
		}
		const previous = response;
		response = yield* tryYoutube(() => previous.getContinuation());
	}
});

export const getThumbnailUrls = (thumbnail: unknown): string[] => {
	const contents = asRecord(thumbnail)?.["contents"];
	let arr: readonly unknown[] = [];
	if (Array.isArray(thumbnail)) {
		arr = thumbnail;
	} else if (Array.isArray(contents)) {
		arr = contents;
	}
	return arr
		.flatMap((item) => {
			const record = asRecord(item);
			const url = stringValue(record?.["url"]);
			if (!url) {
				return [];
			}
			const width = numberValue(record?.["width"]) ?? 0;
			const height = numberValue(record?.["height"]) ?? 0;
			return [{ size: width * height, url: url.startsWith("//") ? `https:${url}` : url }];
		})
		.sort((a, b) => b.size - a.size)
		.map((entry) => entry.url);
};

export const getBestThumbnailUrl = (thumbnail: unknown) => getThumbnailUrls(thumbnail)[0] ?? null;

const CLOCK = /^\d+(?::\d{2}){1,2}$/;
const YOUTUBE_HOST = /^(?:(?:m|music|www)\.)?youtube(?:-nocookie)?\.com$/;

export const isYoutubeHost = (hostname: string) => YOUTUBE_HOST.test(hostname.toLowerCase());

/** The address a pasted link points to, or null when the text is something to search for. */
export const linkedUrl = (text: string) => {
	const link = text.trim();
	const address = link.includes("://") ? link : `https://${link}`;
	return /\s/.test(link) || !URL.canParse(address) ? null : new URL(address);
};

/** How a channel is credited with its videos. */
export const youtubeCreatorCredit = {
	relationshipSchemaSlug: "person-to-video",
	relationshipProperties: { roles: [], roleCodes: ["creator"] },
};

/** The seconds a clock reading such as 1:02:15 stands for. */
export const clockSeconds = (reading: string) =>
	reading.split(":").reduce((total, part) => total * 60 + Number(part), 0);

/** A video in a list of mixed cards; `details` are the lines below its title, such as its age. */
export const youtubeLockupVideo = (item: unknown) => {
	const lockup = asRecord(asRecord(item)?.["lockupViewModel"]);
	const card = asRecord(asRecord(lockup?.["metadata"])?.["lockupMetadataViewModel"]);
	const name = stringValue(asRecord(card?.["title"])?.["content"]);
	const externalId = stringValue(lockup?.["contentId"]);
	if (
		name === null ||
		externalId === null ||
		lockup?.["contentType"] !== "LOCKUP_CONTENT_TYPE_VIDEO"
	) {
		return null;
	}
	const thumbnail = asRecord(asRecord(lockup["contentImage"])?.["thumbnailViewModel"]);
	const overlays = asArray(thumbnail?.["overlays"]).map((overlay) =>
		asRecord(asRecord(overlay)?.["thumbnailBottomOverlayViewModel"]),
	);
	const badges = overlays.flatMap((overlay) => asArray(overlay?.["badges"]));
	const progress = overlays.map((overlay) =>
		asRecord(asRecord(overlay?.["progressBar"])?.["thumbnailOverlayProgressBarViewModel"]),
	);
	const rows = asRecord(asRecord(card?.["metadata"])?.["contentMetadataViewModel"])?.[
		"metadataRows"
	];
	return {
		name,
		externalId,
		watchedPercent:
			progress.map((bar) => numberValue(bar?.["startPercent"])).find((value) => value !== null) ??
			null,
		details: asArray(rows)
			.flatMap((row) => asArray(asRecord(row)?.["metadataParts"]))
			.flatMap((part) => stringValue(asRecord(asRecord(part)?.["text"])?.["content"]) ?? []),
		length:
			badges
				.map((badge) =>
					stringValue(asRecord(asRecord(badge)?.["thumbnailBadgeViewModel"])?.["text"]),
				)
				.find((text) => text !== null && CLOCK.test(text)) ?? null,
	};
};

export const nodeTitle = (value: unknown) => {
	const record = asRecord(value);
	const text = stringValue(record?.["text"]) ?? stringValue(record?.["simpleText"]);
	if (text) {
		return text;
	}
	const runs = record?.["runs"];
	return (
		asArray(runs)
			.map((run) => stringValue(asRecord(run)?.["text"]) ?? "")
			.join("")
			.trim() || "N/A"
	);
};
