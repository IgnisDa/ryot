import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { createYoutubeClient } from "../lib/vendors/youtube";
import { readSavedVideo } from "../providers/video/youtube/shared";
import { TitleResolutionInput, TitleResolutionOutput } from "./schemas";
import { YOUTUBE_LOOKUPS, youtubeRef } from "./youtube";

export default defineOperation({
	input: TitleResolutionInput,
	output: TitleResolutionOutput,
	slug: "import.youtube-resolution",
	name: "Tell saved YouTube videos and songs apart",
	run: ({ items }, host) =>
		Effect.gen(function* () {
			const client = yield* createYoutubeClient(host, "en");
			const results = yield* Effect.forEach(
				items,
				({ index, identifier, entitySchemaSlug }) =>
					readSavedVideo(client, identifier).pipe(
						Effect.map((saved): (typeof TitleResolutionOutput.Type)["results"][number] => {
							if (saved === null) {
								return { index, entityRef: null };
							}
							return saved.isSong && entitySchemaSlug === "video"
								? { index, leftOut: true, entityRef: null }
								: {
										index,
										entityRef: youtubeRef(
											saved.isSong ? "music" : "video",
											identifier,
											saved.title,
										),
									};
						}),
					),
				{ concurrency: YOUTUBE_LOOKUPS },
			);
			return { output: { results } };
		}),
});
