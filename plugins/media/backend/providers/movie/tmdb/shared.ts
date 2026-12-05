import { defineProviderOperation } from "@ryot-app/plugin-backend-sdk/provider";
import { asRecord } from "@ryot-app/plugin-backend-sdk/wire";
import { Effect } from "@ryot-app/plugin-kit/effect";

import { MediaSandboxError } from "../../../lib/failures";
import { normalizePlainDescription } from "../../../lib/plain-description";
import { stringValue } from "../../../lib/records";
import { mediaTranslationResult } from "../../../lib/translation-result";
import {
	getLocalizedTmdbArtwork,
	getTmdbAccessToken,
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
	searchTmdbTitles(host, input, "/search/movie", { title: "title", date: "release_date" }),
);

export const details = defineProviderOperation("details", (input, host) =>
	Effect.flatMap(getTmdbAccessToken(host), (token) =>
		getTmdbMovieDetails(input, host, canonicalLanguage, token),
	),
);

export const resolve = defineProviderOperation("resolve", (input, host) =>
	resolveTmdbImdbId(host, input, "movie", "movie_results"),
);

export const translate = defineProviderOperation("translate", (input, host) =>
	Effect.gen(function* () {
		if (!/^\d+$/.test(input.externalId)) {
			return yield* new MediaSandboxError({
				message: "externalId must be a numeric TMDB movie ID",
			});
		}
		const { region, script, langCode } = parseTranslationLanguage(input.language);
		const token = yield* getTmdbAccessToken(host);
		const [translationsData, imagesData] = yield* Effect.all([
			tmdbGet(host, `/movie/${input.externalId}/translations`, {}, token),
			tmdbLocalizedImages(host, `/movie/${input.externalId}/images`, langCode, token),
		]);
		const [candidate] = orderedTranslationCandidates(translationsData, langCode, region, script);
		const translation = asRecord(candidate?.["data"]);
		const name = stringValue(translation?.["title"]);
		const description = normalizePlainDescription(translation?.["overview"]);
		const image = getLocalizedTmdbArtwork(imagesData, "posters", langCode, "cover");
		return mediaTranslationResult(name, description, image);
	}),
);
