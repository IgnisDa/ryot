import { defineManifest } from "@ryot-app/plugin-backend-sdk/driver";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";
import { asArray, asRecord } from "@ryot-app/plugin-backend-sdk/wire";

import { MediaSandboxError } from "../../../lib/failures";
import { mediaGenreGroups } from "../../../lib/media-genres";
import { numberValue, stringValue, type UnknownRecord } from "../../../lib/records";
import { normalizeRichDescription } from "../../../lib/rich-description";
import {
	createRoleAccumulator,
	creditRoleProperties,
	type RoleRelatedEntity,
} from "../../../lib/role-accumulator";
import { toTitleCase } from "../../../lib/title-case";
import { getHardcoverApiKey, hardcoverGql, idValue } from "../../../lib/vendors/hardcover";
import { graphqlErrorMessage } from "../../../lib/vendors/http";

export const manifest = defineManifest({
	kind: "provider",
	name: "Hardcover",
	slug: "book.hardcover",
});

const collectImages = (imageField: unknown, imagesArray: unknown) => {
	const imageSet = new Set<string>();
	const primary = stringValue(asRecord(imageField)?.["url"]);
	if (primary) {
		imageSet.add(primary);
	}
	if (Array.isArray(imagesArray)) {
		for (const image of imagesArray) {
			const url = stringValue(asRecord(image)?.["url"]);
			if (url) {
				imageSet.add(url);
			}
		}
	}
	return [...imageSet];
};

const collectGenres = Effect.fnUntraced(function* (cachedTags: unknown) {
	const record = asRecord(cachedTags);
	const genreArray = record?.["Genre"];
	if (genreArray === undefined || genreArray === null) {
		return null;
	}
	if (!Array.isArray(genreArray)) {
		return yield* new MediaSandboxError({
			message: "Hardcover cached genre tags must be an array",
		});
	}
	const genreSet = new Set<string>();
	for (const genreItem of genreArray) {
		const tag = asRecord(genreItem)?.["tag"];
		if (typeof tag !== "string") {
			continue;
		}
		const titleTag = toTitleCase(tag.trim());
		if (titleTag) {
			genreSet.add(titleTag);
		}
	}
	return [...genreSet];
});

const collectPeople = (contributions: unknown): RoleRelatedEntity[] => {
	if (!Array.isArray(contributions)) {
		return [];
	}
	const accumulator = createRoleAccumulator();
	for (const contribution of contributions) {
		const contrib = asRecord(contribution);
		if (!contrib) {
			continue;
		}
		const personIdentifier = idValue(contrib["author_id"]);
		if (!personIdentifier) {
			continue;
		}
		const role = stringValue(contrib["contribution"]);
		accumulator.add({
			externalId: personIdentifier,
			providerSlug: "person.hardcover",
			name: stringValue(asRecord(contrib["author"])?.["name"]) ?? "Loading...",
			relationshipProperties: creditRoleProperties(
				role === null ? { code: "author" } : { name: role },
			),
		});
	}
	return accumulator.entities;
};

export const search = defineProvider({
	manifest,
	operation: "search",
	run: (input, host) =>
		Effect.gen(function* () {
			const apiKey = yield* getHardcoverApiKey(host);
			const graphqlQuery = `
query SearchHardcover($query: String!) {
  search(
    page: ${input.page},
    per_page: ${input.pageSize},
    query: $query,
    query_type: "book"
  ) {
    results
  }
}
`;
			const payloadValue = yield* hardcoverGql(
				host,
				{ query: graphqlQuery, variables: { query: input.query } },
				apiKey,
				"Hardcover search request failed",
			);
			const payload = asRecord(payloadValue);
			const resultsData = asRecord(asRecord(asRecord(payload?.["data"])?.["search"])?.["results"]);
			if (!resultsData) {
				return yield* new MediaSandboxError({
					message: "Hardcover returned invalid response structure",
				});
			}
			const found = numberValue(resultsData["found"]);
			const totalItems = found === null ? 0 : Math.max(0, Math.trunc(found));
			const hits = resultsData["hits"];
			const items = asArray(hits).flatMap((hit) => {
				const doc = asRecord(asRecord(hit)?.["document"]);
				const externalId = idValue(doc?.["id"]);
				const title = stringValue(doc?.["title"]);
				if (!doc || !externalId || !title) {
					return [];
				}
				const releaseYear = numberValue(doc["release_year"]);
				const image = stringValue(asRecord(doc["image"])?.["url"]);
				return [
					{
						title,
						externalId,
						...(image === null ? {} : { imageUrl: image }),
						...(releaseYear === null ? {} : { metadata: [releaseYear] as const }),
					},
				];
			});
			return {
				items,
				details: {
					totalItems,
					nextPage: input.page * input.pageSize < totalItems ? input.page + 1 : null,
				},
			};
		}),
});

const collectBookGroupsAndPublishers = (
	accumulator: ReturnType<typeof createRoleAccumulator>,
	bookSeries: unknown,
) => {
	if (!Array.isArray(bookSeries)) {
		return;
	}
	for (const entry of bookSeries) {
		const record = asRecord(entry);
		const seriesRecord = asRecord(record?.["series"]);
		if (seriesRecord) {
			const seriesId = idValue(seriesRecord["id"]);
			if (seriesId) {
				accumulator.add({
					externalId: seriesId,
					providerSlug: "book-group.hardcover",
					relationshipProperties: { roles: ["Member"] },
					name: stringValue(seriesRecord["name"]) ?? "Loading...",
				});
			}
		}
		const publisherRecord = asRecord(record?.["publisher"]);
		const publisherId = idValue(publisherRecord?.["id"]);
		if (!publisherRecord || !publisherId) {
			continue;
		}
		accumulator.add({
			externalId: publisherId,
			providerSlug: "company.hardcover",
			name: stringValue(publisherRecord["name"]) ?? "Loading...",
			relationshipProperties: { roles: [], roleCodes: ["publisher"] },
		});
	}
};

export const details = defineProvider({
	manifest,
	operation: "details",
	run: (input, host) => {
		if (!/^\d+$/.test(input.externalId)) {
			return Effect.fail(
				new MediaSandboxError({ message: "externalId must be a numeric Hardcover book id" }),
			);
		}
		const bookId = Number(input.externalId);
		if (!Number.isSafeInteger(bookId)) {
			return Effect.fail(
				new MediaSandboxError({ message: "externalId must be a safe integer Hardcover book id" }),
			);
		}
		const graphqlQuery = `
query GetHardcoverBookDetails($id: Int!) {
  books_by_pk(id: $id) {
    id
    slug
    pages
    title
    description
    release_date
    release_year
    image { url }
    images { url }
    cached_tags
    contributions {
      contribution
      author_id
      author { name }
    }
    book_series {
      series {
        id
        name
      }
      publisher {
        id
        name
      }
    }
  }
}
`;
		return Effect.gen(function* () {
			const apiKey = yield* getHardcoverApiKey(host);
			const payloadValue = yield* hardcoverGql(
				host,
				{ query: graphqlQuery, variables: { id: bookId } },
				apiKey,
				"Hardcover details request failed",
			);
			const payload = asRecord(payloadValue);
			const errorMessage = graphqlErrorMessage(payload);
			if (errorMessage) {
				return yield* new MediaSandboxError({
					message: `Hardcover details GraphQL error: ${errorMessage}`,
				});
			}
			const bookData = asRecord(asRecord(payload?.["data"])?.["books_by_pk"]);
			if (!bookData) {
				return yield* new MediaSandboxError({ message: "Hardcover returned no book data" });
			}
			const title = typeof bookData["title"] === "string" ? bookData["title"] : "";
			if (!title) {
				return yield* new MediaSandboxError({ message: "Hardcover book data is missing title" });
			}
			const externalId =
				typeof bookData["id"] === "string" && bookData["id"].trim()
					? bookData["id"]
					: input.externalId;
			const pages = numberValue(bookData["pages"]);
			const releaseYear = numberValue(bookData["release_year"]);
			const genres = yield* collectGenres(bookData["cached_tags"]);
			const slug = stringValue(bookData["slug"]);
			const sourceUrl = slug
				? `https://hardcover.app/books/${slug}`
				: `https://hardcover.app/books/${externalId}`;

			const accumulator = createRoleAccumulator(collectPeople(bookData["contributions"]));
			collectBookGroupsAndPublishers(accumulator, bookData["book_series"]);

			return {
				name: title,
				properties: {
					sourceUrl,
					unlinkedCreators: [],
					publishYear: releaseYear,
					publishDate: stringValue(bookData["release_date"]),
					pages: pages === null ? null : Math.max(0, Math.trunc(pages)),
					description: yield* normalizeRichDescription(
						bookData["description"],
						"https://hardcover.app",
					),
					images: collectImages(bookData["image"], bookData["images"]).map((url) => ({
						url,
						type: "remote" as const,
						purpose: "cover" as const,
					})),
				},
				relatedEntityGroups: [
					{
						direction: "incoming" as const,
						relationshipSchemaSlug: "person-to-book",
						synchronization: "authoritative" as const,
						coverage: { status: "complete" as const },
						entities: accumulator.entities.filter(
							(entity) => entity.providerSlug === "person.hardcover",
						),
					},
					{
						direction: "incoming" as const,
						synchronization: "authoritative" as const,
						relationshipSchemaSlug: "company-to-book",
						coverage: { status: "complete" as const },
						entities: accumulator.entities.filter(
							(entity) => entity.providerSlug === "company.hardcover",
						),
					},
					{
						direction: "incoming" as const,
						synchronization: "additive" as const,
						coverage: { status: "complete" as const },
						relationshipSchemaSlug: "book-group-to-book",
						entities: accumulator.entities.filter(
							(entity) => entity.providerSlug === "book-group.hardcover",
						),
					},
					...mediaGenreGroups("book", genres),
				],
			};
		});
	},
});

const resolveIsbnBookId = (payload: null | UnknownRecord) => {
	const editions = asRecord(payload?.["data"])?.["editions"];
	const firstEdition = asRecord(Array.isArray(editions) ? editions[0] : undefined);
	return idValue(firstEdition?.["book_id"]);
};

export const resolve = defineProvider({
	manifest,
	operation: "resolve",
	run: (input, host) => {
		if (input.identifierType !== "isbn") {
			return Effect.fail(
				new MediaSandboxError({ message: "Hardcover resolve supports only isbn identifiers" }),
			);
		}
		const isbnQueries = [
			"query ResolveHardcoverBookByIsbn10($isbn: String!) { editions(where: { isbn_10: { _eq: $isbn } }) { book_id } }",
			"query ResolveHardcoverBookByIsbn13($isbn: String!) { editions(where: { isbn_13: { _eq: $isbn } }) { book_id } }",
		];
		const lookup = (
			apiKey: string,
			index: number,
		): Effect.Effect<
			{ externalId: null | string },
			Effect.Error<ReturnType<typeof hardcoverGql>>
		> => {
			const query = isbnQueries[index];
			if (query === undefined) {
				return Effect.succeed({ externalId: null });
			}
			return hardcoverGql(
				host,
				{ query, variables: { isbn: input.value } },
				apiKey,
				"Hardcover ISBN lookup failed",
			).pipe(
				Effect.flatMap((payloadValue) => {
					const bookId = resolveIsbnBookId(asRecord(payloadValue));
					return bookId ? Effect.succeed({ externalId: bookId }) : lookup(apiKey, index + 1);
				}),
			);
		};
		return getHardcoverApiKey(host).pipe(Effect.flatMap((apiKey) => lookup(apiKey, 0)));
	},
});
