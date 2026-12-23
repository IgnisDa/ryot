import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { createYoutubeClient } from "../lib/vendors/youtube";
import { readVideoFormat } from "../providers/video/youtube/shared";
import { UnfinishedPlaysInput, UnfinishedPlaysOutput } from "./schemas";
import { YOUTUBE_LOOKUPS } from "./youtube";

export default defineOperation({
	input: UnfinishedPlaysInput,
	slug: "import.youtube-plays",
	output: UnfinishedPlaysOutput,
	name: "Find YouTube Shorts and unfinished videos",
	run: ({ items }, host) =>
		Effect.gen(function* () {
			const client = yield* createYoutubeClient(host, "en");
			const videoIds = [...new Set(items.map(({ externalId }) => externalId))];
			const formats = new Map(
				yield* Effect.forEach(
					videoIds,
					(videoId) =>
						readVideoFormat(client, videoId).pipe(
							Effect.map((format) => [videoId, format] as const),
						),
					{ concurrency: YOUTUBE_LOOKUPS },
				),
			);
			const unfinished = items.flatMap(({ seconds, externalId, operationId }) => {
				const format = formats.get(externalId);
				// A video that is gone stays in, so the import reports it.
				if (!format) {
					return [];
				}
				const { isShort, duration } = format;
				const finished = !isShort && duration !== null && (seconds === null || seconds >= duration);
				return finished ? [] : [operationId];
			});
			return { output: { unfinished } };
		}),
});
