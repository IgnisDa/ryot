import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";
import { numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { compareCodeUnits } from "@ryot-io/plugin-kit/schema";

import { numericExternalId } from "../../../lib/external-id";
import { MediaSandboxError } from "../../../lib/failures";
import { normalizePlainDescription } from "../../../lib/plain-description";
import { recordsValue } from "../../../lib/records";
import { mediaTranslationResult } from "../../../lib/translation-result";
import {
	firstTranslationValue,
	getLocalizedTmdbArtwork,
	getTmdbAccess,
	orderedTranslationCandidates,
	parseTranslationLanguage,
	primaryTmdbArtwork,
	tmdbGet,
	tmdbLocalizedImages,
	tmdbSearchDetails,
} from "../../../lib/vendors/tmdb";
import { getImageUrl } from "../../../lib/vendors/tmdb-artwork";

const stripCollectionSuffix = (name: string) =>
	name.endsWith(" Collection") ? name.slice(0, -" Collection".length) : name;

/** TMDB lists parts in no useful order. ISO dates sort as text; a part without one is still to come. */
const releaseOrder = (part: Readonly<Record<string, unknown>>) => {
	const date = stringValue(part["release_date"]) ?? "";
	return date === "" ? "9999" : date;
};

export const search = defineProviderOperation("search", (input, host) =>
	Effect.gen(function* () {
		const access = yield* getTmdbAccess(host);
		const data = yield* tmdbGet(
			host,
			"/search/collection",
			{ language: "en-US", query: input.query, page: String(input.page) },
			access,
		);
		const results = recordsValue(data["results"]);
		const items = results
			.flatMap((collection) => {
				const id = numberValue(collection["id"]);
				const name = stringValue(collection["name"]);
				if (id === null || !name) {
					return [];
				}
				const image = getImageUrl(collection["poster_path"]);
				return [
					{
						title: name,
						externalId: String(Math.trunc(id)),
						...(image === null ? {} : { imageUrl: image }),
					},
				];
			})
			.slice(0, input.pageSize);
		return { items, details: tmdbSearchDetails(input.page, data, results.length) };
	}),
);

export const details = defineProviderOperation("details", (input, host) =>
	Effect.gen(function* () {
		yield* numericExternalId(input.externalId, "TMDB collection");
		const access = yield* getTmdbAccess(host);
		const collectionData = yield* tmdbGet(
			host,
			`/collection/${input.externalId}`,
			{ language: "en" },
			access,
		);
		const rawName = stringValue(collectionData["name"]);
		if (!rawName) {
			return yield* new MediaSandboxError({ message: "TMDB returned no name for this collection" });
		}
		const name = stripCollectionSuffix(rawName);
		const parts = [...recordsValue(collectionData["parts"])].sort(
			(left, right) =>
				compareCodeUnits(releaseOrder(left), releaseOrder(right)) ||
				compareCodeUnits(stringValue(left["title"]) ?? "", stringValue(right["title"]) ?? ""),
		);
		const relatedEntities = parts.flatMap((part, index) => {
			const id = numberValue(part["id"]);
			if (id === null) {
				return [];
			}
			return [
				{
					providerSlug: "movie.tmdb",
					externalId: String(Math.trunc(id)),
					relationshipProperties: { order: index + 1 },
					name: stringValue(part["title"]) ?? "Loading...",
				},
			];
		});
		return {
			name,
			relatedEntityGroups: [
				{
					entities: relatedEntities,
					direction: "outgoing" as const,
					synchronization: "authoritative" as const,
					coverage: { status: "complete" as const },
					relationshipSchemaSlug: "movie-group-to-movie",
				},
			],
			properties: {
				parts: parts.length,
				description: normalizePlainDescription(collectionData["overview"]),
				sourceUrl: `https://www.themoviedb.org/collections/${input.externalId}-${name}`,
				images: primaryTmdbArtwork(collectionData["poster_path"], collectionData["backdrop_path"]),
			},
		};
	}),
);

export const translate = defineProviderOperation("translate", (input, host) =>
	Effect.gen(function* () {
		yield* numericExternalId(input.externalId, "TMDB collection");
		const { region, script, langCode } = parseTranslationLanguage(input.language);
		const access = yield* getTmdbAccess(host);
		const [translationsData, imagesData] = yield* Effect.all(
			[
				tmdbGet(host, `/collection/${input.externalId}/translations`, {}, access),
				tmdbLocalizedImages(host, `/collection/${input.externalId}/images`, langCode, access).pipe(
					Effect.orElseSucceed(() => ({})),
				),
			],
			{ concurrency: "unbounded" },
		);
		const candidates = orderedTranslationCandidates(translationsData, langCode, region, script);
		const translatedName = firstTranslationValue(
			candidates,
			(data) => stringValue(data["title"]) ?? data["name"],
		);
		const name = translatedName ? stripCollectionSuffix(translatedName) : null;
		const description = normalizePlainDescription(
			firstTranslationValue(candidates, (data) => data["overview"]),
		);
		const image = getLocalizedTmdbArtwork(imagesData, "posters", langCode, "cover");
		return mediaTranslationResult(name, description, image);
	}),
);
