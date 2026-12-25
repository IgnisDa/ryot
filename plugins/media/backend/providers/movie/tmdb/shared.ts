import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";
import { asRecord, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { numericExternalId } from "../../../lib/external-id";
import { normalizePlainDescription } from "../../../lib/plain-description";
import { searchWithYear } from "../../../lib/search-year";
import { mediaTranslationResult } from "../../../lib/translation-result";
import {
	getLocalizedTmdbArtwork,
	getTmdbAccess,
	orderedTranslationCandidates,
	parseTranslationLanguage,
	resolveTmdbImdbId,
	searchTmdbTitles,
	tmdbGet,
	tmdbLocalizedImages,
} from "../../../lib/vendors/tmdb";
import { getTmdbMovieDetails } from "./details";

const canonicalLanguage = "en";

export const search = defineProviderOperation("search", (input, host) =>
	searchWithYear(input, (request) =>
		searchTmdbTitles(host, request, "/search/movie", {
			title: "title",
			date: "release_date",
			yearFilter: "primary_release_year",
		}),
	),
);

export const details = defineProviderOperation("details", (input, host) =>
	Effect.flatMap(getTmdbAccess(host), (access) =>
		getTmdbMovieDetails(input, host, canonicalLanguage, access),
	),
);

export const resolve = defineProviderOperation("resolve", (input, host) =>
	resolveTmdbImdbId(host, input, "movie", "movie_results"),
);

export const translate = defineProviderOperation("translate", (input, host) =>
	Effect.gen(function* () {
		yield* numericExternalId(input.externalId, "TMDB movie");
		const { region, script, langCode } = parseTranslationLanguage(input.language);
		const access = yield* getTmdbAccess(host);
		const [translationsData, imagesData] = yield* Effect.all([
			tmdbGet(host, `/movie/${input.externalId}/translations`, {}, access),
			tmdbLocalizedImages(host, `/movie/${input.externalId}/images`, langCode, access),
		]);
		const [candidate] = orderedTranslationCandidates(translationsData, langCode, region, script);
		const translation = asRecord(candidate?.["data"]);
		const name = stringValue(translation?.["title"]);
		const description = normalizePlainDescription(translation?.["overview"]);
		const image = getLocalizedTmdbArtwork(imagesData, "posters", langCode, "cover");
		return mediaTranslationResult(name, description, image);
	}),
);
