import { definePageRecognition } from "@ryot-io/plugin-backend-sdk/browser";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../shared/messages.generated";
import { streamingTitles } from "../lib/streaming-page";
import type { StreamingSubject } from "../lib/streaming-subject";
import {
	chooseBestMetadataLookupTitleMatch,
	type MetadataLookupTitleMatchCandidate,
} from "../lib/title-matching";
import { extractMetadataLookupBaseTitle } from "../lib/title-parsing";
import { search as movieTmdbSearch } from "../providers/movie/tmdb/shared";
import { search as showTmdbSearch } from "../providers/show/tmdb/shared";

const searchProviders = [
	{ search: movieTmdbSearch, entitySchemaSlug: "movie", providerSlug: "movie.tmdb" },
	{ search: showTmdbSearch, entitySchemaSlug: "show", providerSlug: "show.tmdb" },
] as const;

export default definePageRecognition({
	slug: "recognize-streaming-page",
	name: "Recognize the movie or episode on a streaming page",
	run: ({ page }, host, execution) =>
		Effect.gen(function* () {
			for (const { title, episode, entitySchemaSlug } of streamingTitles(page)) {
				const query = extractMetadataLookupBaseTitle(title).trim();
				if (query === "") {
					continue;
				}
				const searched = yield* Effect.forEach(
					searchProviders.filter(
						(provider) =>
							entitySchemaSlug === undefined || provider.entitySchemaSlug === entitySchemaSlug,
					),
					(provider) =>
						provider
							.search({ query, page: 1, pageSize: 20, restricted: false }, host, execution)
							.pipe(
								Effect.map(({ items }) =>
									items.map((item): MetadataLookupTitleMatchCandidate => ({
										title: item.title,
										externalId: item.externalId,
										providerSlug: provider.providerSlug,
										entitySchemaSlug: provider.entitySchemaSlug,
										publishYear:
											item.metadata?.find((value): value is number => typeof value === "number") ??
											null,
									})),
								),
							),
					{ concurrency: 2 },
				);
				const match = chooseBestMetadataLookupTitleMatch({ title, results: searched.flat() });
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
