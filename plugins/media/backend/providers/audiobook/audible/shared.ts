import { defineProviderOperation, searchPageDetails } from "@ryot-io/plugin-backend-sdk/provider";
import { asArray, asRecord, numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import type { CreditRoleCode } from "../../../../shared/credit-roles";
import { recognizedMediaGenres } from "../../../../shared/media-genres";
import { MediaSandboxError } from "../../../lib/failures";
import { mediaGenreGroups } from "../../../lib/media-genres";
import { scaledRating, trimmedString } from "../../../lib/records";
import { remoteImages } from "../../../lib/remote-images";
import { normalizeRichDescription } from "../../../lib/rich-description";
import { type CodedUnlinkedCreator, createRoleAccumulator } from "../../../lib/role-accumulator";
import { searchItem, searchMinutes, searchNames } from "../../../lib/search-item";
import {
	audibleFetchJson,
	type AudibleHost,
	parseReleaseDate,
	parseReleaseYear,
} from "../../../lib/vendors/audible";

const CATALOG_URL = "https://api.audible.com/1.0/catalog/products";

const SIMILARITY_TYPES = [
	"InTheSameSeries",
	"RawSimilarities",
	"ByTheSameAuthor",
	"NextInSameSeries",
	"ByTheSameNarrator",
];

const productImageUrl = (product: Record<string, unknown>, order: readonly string[]) => {
	const images = asRecord(product["product_images"]);
	for (const size of order) {
		const url = stringValue(images?.[size]);
		if (url) {
			return url;
		}
	}
	return null;
};

const fetchSuggestions = (host: AudibleHost, externalId: string) => {
	const suggestionByKey = new Map<
		string,
		{ name: string; externalId: string; providerSlug: string; language: null | string }
	>();
	const fetchType = (
		index: number,
	): Effect.Effect<void, Effect.Error<ReturnType<typeof audibleFetchJson>>> => {
		const similarityType = SIMILARITY_TYPES[index];
		if (similarityType === undefined) {
			return Effect.void;
		}
		const params = new URLSearchParams({
			similarity_type: similarityType,
			response_groups: "media,product_attrs",
		});
		return audibleFetchJson(
			host,
			`${CATALOG_URL}/${externalId}/sims?${params.toString()}`,
			`Audible ${similarityType} suggestions request failed`,
			"Audible",
		).pipe(
			Effect.flatMap((payloadValue) => {
				const products = asRecord(payloadValue)?.["similar_products"];
				for (const product of asArray(products)) {
					const record = asRecord(product);
					const relatedExternalId = stringValue(record?.["asin"]);
					const name = stringValue(record?.["title"]);
					if (!relatedExternalId || !name) {
						continue;
					}
					suggestionByKey.set(`audiobook.audible:${relatedExternalId}`, {
						name,
						externalId: relatedExternalId,
						providerSlug: "audiobook.audible",
						language: stringValue(record?.["language"]),
					});
				}
				return fetchType(index + 1);
			}),
		);
	};
	return fetchType(0).pipe(Effect.map(() => [...suggestionByKey.values()]));
};

export const search = defineProviderOperation("search", (input, host) => {
	const params = new URLSearchParams({
		title: input.query,
		page: String(input.page - 1),
		products_sort_by: "Relevance",
		num_results: String(input.pageSize),
		response_groups: "media,contributors,product_attrs,product_desc,product_extended_attrs",
	});
	return audibleFetchJson(
		host,
		`${CATALOG_URL}?${params.toString()}`,
		"Audible search request failed",
		"Audible",
	).pipe(
		Effect.map((payloadValue) => {
			const payload = asRecord(payloadValue);
			const totalItems = numberValue(payload?.["total_results"]) ?? 0;
			const products = payload?.["products"];
			const items = asArray(products).flatMap((product) => {
				const record = asRecord(product);
				const externalId = trimmedString(record?.["asin"]);
				const title = stringValue(record?.["title"]);
				if (!record || !externalId || !title) {
					return [];
				}
				const publishYear = parseReleaseYear(record["release_date"]);
				const imageUrl = productImageUrl(record, ["500", "2400"]);
				return [
					searchItem({
						title,
						imageUrl,
						externalId,
						description: record["publisher_summary"] ?? record["merchandising_summary"],
						metadata: [
							...searchNames(
								asArray(record["authors"]).map((entry) => stringValue(asRecord(entry)?.["name"])),
							),
							...searchNames(
								asArray(record["narrators"]).map((entry) => stringValue(asRecord(entry)?.["name"])),
							).slice(0, 1),
							publishYear,
							searchMinutes(numberValue(record["runtime_length_min"])),
						],
					}),
				];
			});
			return { items, details: searchPageDetails(input, totalItems) };
		}),
	);
});

const collectGenres = Effect.fnUntraced(function* (categoryLadders: unknown) {
	if (categoryLadders === undefined || categoryLadders === null) {
		return null;
	}
	if (!Array.isArray(categoryLadders)) {
		return yield* new MediaSandboxError({ message: "Audible category ladders must be an array" });
	}
	const candidates: string[] = [];
	for (const ladder of categoryLadders) {
		const steps = asRecord(ladder)?.["ladder"];
		if (steps !== undefined && steps !== null && !Array.isArray(steps)) {
			return yield* new MediaSandboxError({
				message: "Audible category ladder steps must be an array",
			});
		}
		for (const step of asArray(steps)) {
			const name = trimmedString(asRecord(step)?.["name"]);
			if (name) {
				candidates.push(name);
			}
		}
	}
	return recognizedMediaGenres(candidates);
});

const collectContributors = (
	accumulator: ReturnType<typeof createRoleAccumulator>,
	unlinkedCreators: CodedUnlinkedCreator[],
	contributors: unknown,
	roleCode: CreditRoleCode,
) => {
	for (const contributor of asArray(contributors)) {
		const record = asRecord(contributor);
		if (!record) {
			continue;
		}
		const relatedName = trimmedString(record["name"]);
		const asin = trimmedString(record["asin"]);
		if (asin) {
			accumulator.add({
				externalId: asin,
				name: relatedName,
				providerSlug: "person.audible",
				relationshipProperties: { roles: [], roleCodes: [roleCode] },
			});
		} else {
			unlinkedCreators.push({ roleCode, name: relatedName });
		}
	}
};

const providerRatingValue = (rating: null | Record<string, unknown>) => {
	const numReviews = numberValue(rating?.["num_reviews"]) ?? 0;
	if (numReviews <= 0) {
		return null;
	}
	const average = asRecord(rating?.["overall_distribution"])?.["display_average_rating"];
	if (average == null) {
		return null;
	}
	const parsed = Number(average);
	return scaledRating(Number.isFinite(parsed) ? parsed : null, 20);
};

export const details = defineProviderOperation("details", (input, host) => {
	const params = new URLSearchParams({
		image_sizes: "2400",
		response_groups:
			"contributors,category_ladders,media,product_attrs,product_extended_attrs,series,rating",
	});
	return Effect.gen(function* () {
		const [payloadValue, suggestions] = yield* Effect.all(
			[
				audibleFetchJson(
					host,
					`${CATALOG_URL}/${input.externalId}?${params.toString()}`,
					"Audible details request failed",
					"Audible",
				),
				fetchSuggestions(host, input.externalId),
			],
			{ concurrency: "unbounded" },
		);
		const product = asRecord(asRecord(payloadValue)?.["product"]);
		if (!product) {
			return yield* new MediaSandboxError({ message: "Audible returned no product data" });
		}
		const title = stringValue(product["title"]);
		if (!title) {
			return yield* new MediaSandboxError({ message: "Audible product is missing title" });
		}

		const language = stringValue(product["language"]);
		const imageUrl = productImageUrl(product, ["2400", "500"]);
		const runtime = numberValue(product["runtime_length_min"]);
		const rating = asRecord(product["rating"]);
		const adultProduct = product["is_adult_product"];
		const genres = yield* collectGenres(product["category_ladders"]);

		const accumulator = createRoleAccumulator();
		const unlinkedCreators: CodedUnlinkedCreator[] = [];
		collectContributors(accumulator, unlinkedCreators, product["authors"], "author");
		collectContributors(accumulator, unlinkedCreators, product["narrators"], "narrator");

		for (const series of asArray(product["series"])) {
			const record = asRecord(series);
			const seriesExternalId = stringValue(record?.["asin"]);
			if (!seriesExternalId) {
				continue;
			}
			accumulator.add({
				externalId: seriesExternalId,
				providerSlug: "audiobook-group.audible",
				relationshipProperties: { roles: ["Member"] },
				name: stringValue(record?.["title"]) ?? "Loading...",
			});
		}

		return {
			name: title,
			properties: {
				unlinkedCreators,
				images: remoteImages([imageUrl, "cover"]),
				providerRating: providerRatingValue(rating),
				runtime: runtime === null ? null : Math.trunc(runtime),
				publishYear: parseReleaseYear(product["release_date"]),
				publishDate: parseReleaseDate(product["release_date"]),
				sourceUrl: `https://www.audible.com/pd/${input.externalId}`,
				sexualContent: typeof adultProduct === "boolean" ? adultProduct : null,
				description: yield* normalizeRichDescription(
					product["publisher_summary"] ?? product["merchandising_summary"] ?? null,
					"https://www.audible.com",
				),
			},
			relatedEntityGroups: [
				{
					direction: "incoming" as const,
					synchronization: "authoritative" as const,
					coverage: { status: "complete" as const },
					relationshipSchemaSlug: "person-to-audiobook",
					entities: accumulator.entities.filter(
						(entity) => entity.providerSlug === "person.audible",
					),
				},
				{
					direction: "incoming" as const,
					synchronization: "additive" as const,
					coverage: { status: "complete" as const },
					relationshipSchemaSlug: "audiobook-group-to-audiobook",
					entities: accumulator.entities.filter(
						(entity) => entity.providerSlug === "audiobook-group.audible",
					),
				},
				{
					direction: "outgoing" as const,
					synchronization: "authoritative" as const,
					coverage: { status: "complete" as const },
					relationshipSchemaSlug: "media-suggestion",
					// Audible also suggests the translated editions of an author's books.
					entities: suggestions.flatMap(({ language: suggested, ...entity }) =>
						language === null || suggested === null || suggested === language ? [entity] : [],
					),
				},
				...mediaGenreGroups("audiobook", genres),
			],
		};
	});
});
