import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { createYoutubeClient } from "../lib/vendors/youtube";
import { ShortVideoLookupInput, ShortVideoLookupOutput } from "./schemas";
import { readVideoFormats } from "./youtube";

export default defineOperation({
	name: "Find YouTube Shorts",
	input: ShortVideoLookupInput,
	slug: "import.youtube-shorts",
	output: ShortVideoLookupOutput,
	run: ({ externalIds }, host) =>
		Effect.gen(function* () {
			const formats = yield* readVideoFormats(yield* createYoutubeClient(host, "en"), externalIds);
			return {
				output: { shortVideos: externalIds.filter((id) => formats.get(id)?.isShort === true) },
			};
		}),
});
