import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import {
	MetadataLookupInput,
	MetadataLookupOutput,
	type MetadataLookupResult,
} from "../../shared/integration-operations";
import { MediaSandboxError } from "../lib/failures";
import {
	chooseBestMetadataLookupTitleMatch,
	type MetadataLookupTitleMatchCandidate,
} from "../lib/title-matching";
import {
	extractMetadataLookupBaseTitle,
	extractMetadataLookupSeasonEpisode,
} from "../lib/title-parsing";
import {
	manifest as movieTmdbManifest,
	search as movieTmdbSearch,
} from "../providers/movie/tmdb/shared";
import {
	manifest as showTmdbManifest,
	search as showTmdbSearch,
} from "../providers/show/tmdb/shared";

const searchProviders = [
	{ script: movieTmdbSearch, entitySchemaSlug: "movie", providerSlug: movieTmdbManifest.slug },
	{ script: showTmdbSearch, entitySchemaSlug: "show", providerSlug: showTmdbManifest.slug },
] as const;

const notFound = { notFound: true, status: "notFound" } as const satisfies MetadataLookupResult;

export default defineOperation({
	name: "Metadata Lookup",
	slug: "metadata-lookup",
	input: MetadataLookupInput,
	output: MetadataLookupOutput,
	public: {
		auth: "integration",
		title: "Match extension titles",
		hints: { readOnly: true, idempotent: true, destructive: false },
		description:
			"Match browser extension titles against TMDB movies and shows and return provider identifiers or per-title misses. Requires a browser extension integration and does not import entities.",
	},
	run: (input, host) =>
		Effect.gen(function* () {
			const titles = input.titles.map((title) => title.trim());
			if (titles.some((title) => title === "")) {
				return yield* new MediaSandboxError({ message: "title is required" });
			}

			const integration = yield* host.getCurrentIntegration();
			if (integration.provider !== "ryot_browser_extension") {
				return yield* new MediaSandboxError({
					message: "Integration is not a browser extension integration",
				});
			}

			const results: MetadataLookupResult[] = [];
			for (const title of titles) {
				const query = extractMetadataLookupBaseTitle(title).trim();
				if (!query) {
					return yield* new MediaSandboxError({ message: "title is required" });
				}

				const searched = yield* Effect.forEach(
					searchProviders,
					(provider) =>
						provider.script
							.run({ query, page: 1, pageSize: 20 }, host)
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
				if (!match) {
					results.push(notFound);
					continue;
				}

				const showInformation =
					match.entitySchemaSlug === "show" ? extractMetadataLookupSeasonEpisode(title) : undefined;
				results.push({
					status: "found",
					title: match.title,
					...(showInformation ? { showInformation } : {}),
					data: { source: "tmdb", lot: match.entitySchemaSlug, identifier: match.externalId },
				});
			}

			return { results };
		}).pipe(Effect.map((output) => ({ output }))),
});
