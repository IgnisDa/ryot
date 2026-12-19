import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import {
	chooseBestMetadataLookupTitleMatch,
	type MetadataLookupTitleMatchCandidate,
} from "../lib/title-matching";
import { extractMetadataLookupBaseTitle } from "../lib/title-parsing";
import { search as movieSearch } from "../providers/movie/tmdb/shared";
import { search as showSearch } from "../providers/show/tmdb/shared";
import { NetflixResolutionInput, NetflixResolutionOutput } from "./schemas";

export default defineOperation({
	input: NetflixResolutionInput,
	name: "Resolve Netflix titles",
	output: NetflixResolutionOutput,
	slug: "import.netflix-resolution",
	run: (input, host, execution) =>
		Effect.gen(function* () {
			const results: Array<(typeof NetflixResolutionOutput.Type)["results"][number]> = [];
			for (const item of input.items) {
				const query = extractMetadataLookupBaseTitle(item.title);
				let preferredEntitySchemaSlug: "show" | "movie" | undefined;
				if (item.entitySchemaSlug === "show" || item.entitySchemaSlug === "movie") {
					preferredEntitySchemaSlug = item.entitySchemaSlug;
				}
				const lookup = yield* Effect.gen(function* () {
					const movie =
						preferredEntitySchemaSlug === "show"
							? []
							: (yield* movieSearch(
									{ query, page: 1, pageSize: 20, restricted: false },
									host,
									execution,
								)).items;
					const show =
						preferredEntitySchemaSlug === "movie"
							? []
							: (yield* showSearch(
									{ query, page: 1, pageSize: 20, restricted: false },
									host,
									execution,
								)).items;
					const candidates: MetadataLookupTitleMatchCandidate[] = [
						...movie.map((value): MetadataLookupTitleMatchCandidate => ({
							title: value.title,
							entitySchemaSlug: "movie",
							providerSlug: "movie.tmdb",
							externalId: value.externalId,
							publishYear:
								value.metadata?.find(
									(metadataValue): metadataValue is number => typeof metadataValue === "number",
								) ?? null,
						})),
						...show.map((value): MetadataLookupTitleMatchCandidate => ({
							title: value.title,
							entitySchemaSlug: "show",
							providerSlug: "show.tmdb",
							externalId: value.externalId,
							publishYear:
								value.metadata?.find(
									(metadataValue): metadataValue is number => typeof metadataValue === "number",
								) ?? null,
						})),
					];
					return chooseBestMetadataLookupTitleMatch({
						title: item.title,
						results: candidates,
						preferredEntitySchemaSlug,
					});
				}).pipe(Effect.result);
				if (lookup._tag === "Success" && lookup.success) {
					const match = lookup.success;
					results.push({
						index: item.index,
						entityRef: {
							kind: "resolved",
							sourceLabel: match.title,
							externalId: match.externalId,
							providerSlug: match.providerSlug,
							entitySchemaSlug: match.entitySchemaSlug,
						},
					});
				} else {
					results.push({ entityRef: null, index: item.index });
				}
			}
			return { results };
		}).pipe(Effect.map((output) => ({ output }))),
});
