import { asArray, asRecord, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { MediaSandboxError } from "../../../lib/failures";
import { nodeTitle, youtubeLockupVideo, youtubePageSections } from "../../../lib/vendors/youtube";
import { type HistoryClient, requireSignedIn } from "../../../lib/vendors/youtube-history";

const MAXIMUM_PAGES = 10;
/** The headings of the days the sync reads, by how many days ago they were. */
const RECENT_DAYS = ["Today", "Yesterday"];

const pageItems = (response: unknown, first: boolean) => {
	if (first) {
		return youtubePageSections(response) ?? [];
	}
	return asArray(asRecord(response)?.["onResponseReceivedActions"]).flatMap((action) =>
		asArray(asRecord(asRecord(action)?.["appendContinuationItemsAction"])?.["continuationItems"]),
	);
};

/** The Shorts in a shelf, which YouTube sets apart from the other videos of the same hours. */
const shelfShortIds = (item: unknown) =>
	asArray(asRecord(asRecord(item)?.["reelShelfRenderer"])?.["items"]).flatMap((entry) => {
		const lockup = asRecord(asRecord(entry)?.["shortsLockupViewModel"]);
		const command = asRecord(asRecord(lockup?.["onTap"])?.["innertubeCommand"]);
		return stringValue(asRecord(command?.["reelWatchEndpoint"])?.["videoId"]) ?? [];
	});

/**
 * The videos watched today and, for `days` 2, yesterday, with how much of each YouTube counts as
 * watched, and how many Shorts were watched each day. Running live streams have no length and are
 * left out. `complete` is false when those days go on past the last page it reads.
 */
export const readVideoHistory = Effect.fn(function* (
	client: Pick<HistoryClient, "getVideoHistory">,
	days: 1 | 2,
) {
	const videos = new Map<
		string,
		{ title: string; videoId: string; daysAgo: number; watchedPercent: number }
	>();
	const shorts = new Map<number, Set<string>>();
	let complete = false;
	let continuation: string | undefined;
	for (let page = 0; page < MAXIMUM_PAGES; page++) {
		const items = pageItems(yield* client.getVideoHistory(continuation), page === 0);
		const sections = items
			.map((item) => asRecord(asRecord(item)?.["itemSectionRenderer"]))
			.filter((section) => section !== null);
		if (sections.length === 0) {
			return yield* new MediaSandboxError({ message: "Unrecognized YouTube history response" });
		}
		let reachedOlderDay = false;
		for (const section of sections) {
			const contents = asArray(section["contents"]);
			yield* requireSignedIn("YouTube", contents);
			const heading = asRecord(asRecord(section["header"])?.["itemSectionHeaderRenderer"]);
			const daysAgo = RECENT_DAYS.indexOf(nodeTitle(heading?.["title"]));
			if (daysAgo === -1 || daysAgo >= days) {
				reachedOlderDay = true;
				continue;
			}
			const watchedShorts = shorts.get(daysAgo) ?? new Set();
			shorts.set(daysAgo, watchedShorts);
			for (const item of contents) {
				for (const shortId of shelfShortIds(item)) {
					watchedShorts.add(shortId);
				}
				const video = youtubeLockupVideo(item);
				if (video === null || video.length === null || video.watchedPercent === null) {
					continue;
				}
				const key = `${daysAgo}:${video.externalId}`;
				videos.set(
					key,
					videos.get(key) ?? {
						daysAgo,
						title: video.name,
						videoId: video.externalId,
						watchedPercent: video.watchedPercent,
					},
				);
			}
		}
		const next = items
			.map((item) => {
				const endpoint = asRecord(asRecord(item)?.["continuationItemRenderer"]);
				const command = asRecord(endpoint?.["continuationEndpoint"])?.["continuationCommand"];
				return stringValue(asRecord(command)?.["token"]);
			})
			.find((token) => token !== null);
		if (reachedOlderDay || next === undefined) {
			complete = true;
			break;
		}
		continuation = next;
	}
	return {
		complete,
		videos: [...videos.values()],
		shorts: [...shorts].map(([daysAgo, { size }]) => ({ daysAgo, count: size })),
	};
});
