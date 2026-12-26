import type { ProviderTranslateInput } from "@ryot-io/plugin-backend-sdk/provider";
import { stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { numericExternalId } from "../../../lib/external-id";
import { normalizePlainDescription } from "../../../lib/plain-description";
import { mediaTranslationResult } from "../../../lib/translation-result";
import {
	firstTranslationValue,
	getLocalizedTmdbArtwork,
	orderedTranslationCandidates,
	parseTranslationLanguage,
	type TmdbAccess,
	tmdbGet,
	type TmdbHost,
	tmdbLocalizedImages,
} from "../../../lib/vendors/tmdb";
import { tmdbShowChildPath } from "./child-path";

const getTranslationRequest = Effect.fnUntraced(function* (input: ProviderTranslateInput) {
	const id = yield* numericExternalId(input.externalId, "TMDB show");
	const path = input.entitySchemaSlug === "show" ? `/tv/${id}` : yield* tmdbShowChildPath(input);
	const episode = input.entitySchemaSlug === "show-episode";
	return {
		imagesPath: `${path}/images`,
		translationsPath: `${path}/translations`,
		imageKey: episode ? "stills" : "posters",
		purpose: episode ? ("still" as const) : ("cover" as const),
	};
});

export const translateTmdbShow = (
	input: ProviderTranslateInput,
	host: TmdbHost,
	access: TmdbAccess,
) => {
	return Effect.gen(function* () {
		const request = yield* getTranslationRequest(input);
		const { region, script, langCode } = parseTranslationLanguage(input.language);
		const [translationsData, imagesData] = yield* Effect.all([
			tmdbGet(host, request.translationsPath, {}, access),
			tmdbLocalizedImages(host, request.imagesPath, langCode, access).pipe(
				Effect.orElseSucceed(() => ({})),
			),
		]);
		const candidates = orderedTranslationCandidates(translationsData, langCode, region, script);
		const name = firstTranslationValue(
			candidates,
			(data) => stringValue(data["name"]) ?? data["title"],
		);
		const description = normalizePlainDescription(
			firstTranslationValue(candidates, (data) => data["overview"]),
		);
		const image = getLocalizedTmdbArtwork(imagesData, request.imageKey, langCode, request.purpose);
		return mediaTranslationResult(name, description, image);
	});
};
