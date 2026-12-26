import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";
import type { ProviderTranslateInput } from "@ryot-io/plugin-backend-sdk/provider";
import { asRecord, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { numericExternalId } from "../../../lib/external-id";
import { MediaSandboxError } from "../../../lib/failures";
import { searchWithYear } from "../../../lib/search-year";
import {
	bcp47ToTvdb,
	buildTranslationResult,
	getLocalizedArtwork,
	searchTvdb,
	tvdbGet,
	tvdbGetOptional,
} from "../../../lib/vendors/tvdb";
import { getTvdbShowDetails } from "./details";

const getTranslationRequest = Effect.fnUntraced(function* (
	input: ProviderTranslateInput,
	providerLanguage: string,
) {
	yield* numericExternalId(input.externalId, "TVDB");
	if (input.entitySchemaSlug === "show") {
		return {
			detailsPath: `/series/${input.externalId}/extended`,
			translationPath: `/series/${input.externalId}/translations/${providerLanguage}`,
		};
	}
	const properties = asRecord(input.properties);
	if (!properties) {
		return yield* new MediaSandboxError({
			message: "properties must be an object for TVDB show translation",
		});
	}
	yield* numericExternalId(
		stringValue(properties["parentShowExternalId"]),
		"TVDB show",
		"parentShowExternalId",
	);
	if (input.entitySchemaSlug === "show-season") {
		return {
			detailsPath: `/seasons/${input.externalId}/extended`,
			translationPath: `/seasons/${input.externalId}/translations/${providerLanguage}`,
		};
	}
	if (input.entitySchemaSlug === "show-episode") {
		return {
			detailsPath: `/episodes/${input.externalId}/extended`,
			translationPath: `/episodes/${input.externalId}/translations/${providerLanguage}`,
		};
	}
	return yield* new MediaSandboxError({
		message: "show.tvdb translate supports only show, show-season, and show-episode",
	});
});

export const search = defineProviderOperation("search", (input, host) =>
	searchWithYear(input, (request) =>
		searchTvdb(host, request, { type: "series", year: request.year, nameKeys: ["name", "title"] }),
	),
);

export const details = defineProviderOperation("details", (input, host) =>
	getTvdbShowDetails(input, host, "en"),
);

export const translate = defineProviderOperation("translate", (input, host) => {
	const providerLanguage = bcp47ToTvdb(input.language);
	return Effect.gen(function* () {
		const request = yield* getTranslationRequest(input, providerLanguage);
		const [translationData, detailsData] = yield* Effect.all([
			tvdbGetOptional(host, request.translationPath),
			tvdbGet(host, request.detailsPath).pipe(Effect.orElseSucceed(() => null)),
		]);
		const detailsShow = detailsData ? asRecord(detailsData["data"]) : null;
		const artworks = detailsShow ? (detailsShow["artworks"] ?? detailsShow["artwork"]) : null;
		const purpose = input.entitySchemaSlug === "show-episode" ? "still" : "cover";
		const image = getLocalizedArtwork(artworks, providerLanguage, purpose);
		return buildTranslationResult(translationData, image);
	});
});
