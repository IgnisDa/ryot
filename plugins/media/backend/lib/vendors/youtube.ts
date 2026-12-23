import { withApprovedDependencyRuntime } from "@ryot-io/plugin-backend-sdk/dependency-runtime";
import type { ProviderSearchResultItem } from "@ryot-io/plugin-backend-sdk/provider";
import { asRecord, numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import type { YoutubeiHost } from "@ryot-io/plugin-backend-sdk/youtubei";
import { createYoutubeClient as createSdkYoutubeClient } from "@ryot-io/plugin-backend-sdk/youtubei";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { MediaSandboxError, toMediaSandboxError } from "../failures";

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

type SearchPage = { has_continuation: boolean; getContinuation: () => Promise<unknown> };

const isSearchPage = (value: unknown): value is SearchPage =>
	typeof asRecord(value)?.["has_continuation"] === "boolean" &&
	typeof asRecord(value)?.["getContinuation"] === "function";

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
			return [{ url, size: width * height }];
		})
		.sort((a, b) => b.size - a.size)
		.map((entry) => entry.url);
};

export const getBestThumbnailUrl = (thumbnail: unknown) => getThumbnailUrls(thumbnail)[0] ?? null;
