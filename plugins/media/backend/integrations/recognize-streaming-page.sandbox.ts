import { browserSiteOf, definePageRecognition } from "@ryot-io/plugin-backend-sdk/browser";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../shared/messages.generated";
import { streamingTitles } from "../lib/streaming-page";
import type { StreamingSubject } from "../lib/streaming-subject";
import { matchTmdbTitle } from "../lib/tmdb-title-match";
import { isYoutubeHost } from "../lib/vendors/youtube";

export default definePageRecognition({
	slug: "recognize-streaming-page",
	name: "Recognize the movie or episode on a streaming page",
	run: ({ page }, host, execution) =>
		Effect.gen(function* () {
			if (isYoutubeHost(browserSiteOf(page.url) ?? "")) {
				return null;
			}
			for (const { title, episode, entitySchemaSlug } of streamingTitles(page)) {
				const match = yield* matchTmdbTitle({ title, entitySchemaSlug }, host, execution);
				if (match?.entitySchemaSlug === "movie") {
					const subject: StreamingSubject = { lot: "movie", identifier: match.externalId };
					return { subject, label: match.title };
				}
				if (match && episode) {
					const subject: StreamingSubject = {
						...episode,
						lot: "show",
						identifier: match.externalId,
					};
					return {
						subject,
						label: catalogMessage("streaming.episode", { ...episode, title: match.title }),
					};
				}
			}
			return null;
		}),
});
