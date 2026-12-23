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

/**
 * The videos watched today and, for `days` 2, yesterday, with how much of each YouTube counts as
 * watched. Shorts sit in shelves of their own and running live streams have no length; both are left
 * out.
 */
export const readVideoHistory = Effect.fn(function* (
	client: Pick<HistoryClient, "getVideoHistory">,
	days: 1 | 2,
) {
	const videos = new Map<
		string,
		{ title: string; videoId: string; daysAgo: number; watchedPercent: number }
	>();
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
			for (const item of contents) {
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
			break;
		}
		continuation = next;
	}
	return [...videos.values()];
});
