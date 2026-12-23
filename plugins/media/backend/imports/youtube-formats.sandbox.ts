import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { createYoutubeClient } from "../lib/vendors/youtube";
import { VideoFormatLookupInput, VideoFormatLookupOutput } from "./schemas";
import { readVideoFormats } from "./youtube";

export default defineOperation({
	input: VideoFormatLookupInput,
	slug: "import.youtube-formats",
	output: VideoFormatLookupOutput,
	name: "Look up YouTube video formats",
	run: ({ externalIds }, host) =>
		Effect.gen(function* () {
			const formats = yield* readVideoFormats(yield* createYoutubeClient(host, "en"), externalIds);
			return { output: { formats } };
		}),
});
