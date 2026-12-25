import type {
	ProviderDetailsInput,
	ProviderDetailsResult,
} from "@ryot-io/plugin-backend-sdk/provider";
import { asRecord, numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { creditInventory, isCreditInventoryArray } from "../../../lib/credit-inventory";
import { numericExternalId } from "../../../lib/external-id";
import { toMediaSandboxError } from "../../../lib/failures";
import { collectGenreNames, genreName, mediaGenreGroups } from "../../../lib/media-genres";
import { originalLanguageProperties } from "../../../lib/original-language";
import { normalizePlainDescription } from "../../../lib/plain-description";
import { parsePublishDate, parsePublishYear } from "../../../lib/publish-date";
import type { UnknownRecord } from "../../../lib/records";
import {
	collectCompanies,
	collectPeople,
	collectSuggestions,
	collectTrailers,
	collectWatchProviders,
	primaryTmdbArtwork,
	type TmdbAccess,
	tmdbGet,
	type TmdbHost,
} from "../../../lib/vendors/tmdb";

const buildDetailsResult = (
	input: ProviderDetailsInput,
	movieData: UnknownRecord,
	genres: null | readonly string[],
): ProviderDetailsResult => {
	const full = input.level !== "base";
	const creditsData = asRecord(movieData["credits"]) ?? {};
	const recommendationsData = asRecord(movieData["recommendations"]) ?? {};
	const watchProvidersData = asRecord(movieData["watch/providers"]) ?? {};
	const hasCredits = Array.isArray(creditsData["cast"]) && Array.isArray(creditsData["crew"]);
	const hasCompanies = Array.isArray(movieData["production_companies"]);
	const title = stringValue(movieData["title"]);
	if (!title) {
		throw new Error("TMDB returned no title for this movie");
	}
	const runtimeValue = numberValue(movieData["runtime"]);
	const runtime = runtimeValue !== null && runtimeValue > 0 ? Math.trunc(runtimeValue) : null;
	const voteAverage = numberValue(movieData["vote_average"]);
	const providerRating = voteAverage !== null && voteAverage > 0 ? voteAverage * 10 : null;
	const collection = asRecord(movieData["belongs_to_collection"]);
	const collectionIdValue = numberValue(collection?.["id"]);
	const collectionId = collectionIdValue === null ? null : String(Math.trunc(collectionIdValue));
	const groups = collectionId
		? [
				{
					externalId: collectionId,
					providerSlug: "movie-group.tmdb",
					relationshipProperties: { roles: ["Member"] },
					name: stringValue(collection?.["name"]) ?? "Loading...",
				},
			]
		: [];
	const people = hasCredits ? collectPeople(creditsData["cast"], creditsData["crew"]) : [];
	return {
		name: title,
		properties: {
			runtime,
			providerRating,
			productionStatus: stringValue(movieData["status"]),
			sexualContent: typeof movieData["adult"] === "boolean" ? movieData["adult"] : null,
			...originalLanguageProperties(movieData["original_language"], "tmdb"),
			trailers: collectTrailers(movieData["videos"]),
			publishDate: parsePublishDate(movieData["release_date"]),
			publishYear: parsePublishYear(movieData["release_date"]),
			watchProviders: collectWatchProviders(watchProvidersData),
			description: normalizePlainDescription(movieData["overview"]),
			sourceUrl: `https://www.themoviedb.org/movie/${input.externalId}`,
			images: primaryTmdbArtwork(movieData["poster_path"], movieData["backdrop_path"]),
		},
		relatedEntityGroups: [
			...creditInventory(
				"person-to-movie",
				full && hasCredits ? people : undefined,
				full &&
					!(
						isCreditInventoryArray(creditsData["cast"], "id") &&
						isCreditInventoryArray(creditsData["crew"], "id")
					)
					? "TMDB movie credits did not include cast and crew arrays"
					: undefined,
			),
			...creditInventory(
				"company-to-movie",
				full && hasCompanies
					? collectCompanies([[movieData["production_companies"], "production_company"]])
					: undefined,
				full && !isCreditInventoryArray(movieData["production_companies"], "id")
					? "TMDB movie production companies inventory was missing or malformed"
					: undefined,
			),
			{
				entities: groups,
				direction: "incoming",
				synchronization: "additive",
				coverage: { status: "complete" },
				relationshipSchemaSlug: "movie-group-to-movie",
			},
			...(full
				? [
						{
							direction: "outgoing" as const,
							synchronization: "authoritative" as const,
							coverage: { status: "complete" as const },
							relationshipSchemaSlug: "media-suggestion",
							entities: collectSuggestions(recommendationsData["results"], {
								providerSlug: "movie.tmdb",
								nameKeys: ["title", "original_title"],
							}),
						},
					]
				: []),
			...mediaGenreGroups("movie", genres),
		],
	};
};

export const getTmdbMovieDetails = (
	input: ProviderDetailsInput,
	host: TmdbHost,
	language: string,
	access: TmdbAccess,
) => {
	const appended =
		input.level === "base"
			? "videos,watch/providers"
			: "videos,watch/providers,credits,recommendations";
	return numericExternalId(input.externalId, "TMDB movie").pipe(
		Effect.andThen(
			tmdbGet(
				host,
				`/movie/${input.externalId}`,
				{ language, append_to_response: appended },
				access,
			),
		),
		Effect.flatMap((movieData) =>
			collectGenreNames("TMDB genres", movieData["genres"], genreName).pipe(
				Effect.flatMap((genres) =>
					Effect.try({
						catch: toMediaSandboxError,
						try: () => buildDetailsResult(input, movieData, genres),
					}),
				),
			),
		),
	);
};
