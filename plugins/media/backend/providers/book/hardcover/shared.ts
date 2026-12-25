import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { numericExternalId } from "../../../lib/external-id";
import { MediaSandboxError } from "../../../lib/failures";
import { mediaGenreGroups } from "../../../lib/media-genres";
import { positiveInt } from "../../../lib/records";
import { remoteImages } from "../../../lib/remote-images";
import { normalizeRichDescription } from "../../../lib/rich-description";
import { createRoleAccumulator, creditRoleProperties } from "../../../lib/role-accumulator";
import { searchItem, searchNames, searchPages } from "../../../lib/search-item";
import { toTitleCase } from "../../../lib/title-case";
import { hardcoverQueries, hardcoverQuery, searchHardcover } from "../../../lib/vendors/hardcover";

export const search = defineProviderOperation("search", (input, host) =>
	searchHardcover(host, input, hardcoverQueries.bookSearch, (document) =>
		document.title.trim()
			? [
					searchItem({
						title: document.title,
						externalId: document.id,
						imageUrl: document.image?.url,
						description: document.description,
						metadata: [
							...searchNames(document.author_names ?? []),
							document.release_year,
							searchPages(document.pages),
						],
					}),
				]
			: [],
	),
);

export const details = defineProviderOperation("details", (input, host) =>
	Effect.gen(function* () {
		const id = yield* numericExternalId(input.externalId, "Hardcover book");
		const { books_by_pk: book } = yield* hardcoverQuery(host, hardcoverQueries.bookDetails, { id });
		if (!book) {
			return yield* new MediaSandboxError({ message: "Hardcover returned no book data" });
		}
		if (!book.title) {
			return yield* new MediaSandboxError({ message: "Hardcover book data is missing title" });
		}
		const people = createRoleAccumulator();
		for (const contribution of book.contributions) {
			people.add({
				providerSlug: "person.hardcover",
				externalId: String(contribution.author_id),
				name: contribution.author?.name ?? "Loading...",
				relationshipProperties: creditRoleProperties(
					contribution.contribution === null
						? { code: "author" }
						: { name: contribution.contribution },
				),
			});
		}
		const series = createRoleAccumulator();
		for (const entry of book.book_series) {
			if (entry.series) {
				series.add({
					name: entry.series.name,
					externalId: String(entry.series.id),
					providerSlug: "book-group.hardcover",
					relationshipProperties: { roles: ["Member"] },
				});
			}
		}
		const publisher = book.default_physical_edition?.publisher;
		return {
			name: book.title,
			properties: {
				unlinkedCreators: [],
				publishYear: book.release_year,
				publishDate: book.release_date,
				pages: positiveInt(book.pages),
				sourceUrl: `https://hardcover.app/books/${book.slug ?? book.id}`,
				description: yield* normalizeRichDescription(book.description, "https://hardcover.app"),
				images: remoteImages(
					...[book.image, ...book.images].map((image) => [image?.url, "cover"] as const),
				),
			},
			relatedEntityGroups: [
				{
					entities: people.entities,
					direction: "incoming" as const,
					relationshipSchemaSlug: "person-to-book",
					synchronization: "authoritative" as const,
					coverage: { status: "complete" as const },
				},
				{
					direction: "incoming" as const,
					synchronization: "authoritative" as const,
					relationshipSchemaSlug: "company-to-book",
					coverage: { status: "complete" as const },
					entities: publisher
						? [
								{
									externalId: String(publisher.id),
									providerSlug: "company.hardcover",
									name: publisher.name ?? "Loading...",
									relationshipProperties: { roles: [], roleCodes: ["publisher" as const] },
								},
							]
						: [],
				},
				{
					entities: series.entities,
					direction: "incoming" as const,
					synchronization: "additive" as const,
					coverage: { status: "complete" as const },
					relationshipSchemaSlug: "book-group-to-book",
				},
				...mediaGenreGroups(
					"book",
					book.cached_tags.Genre?.map(({ tag }) => toTitleCase(tag.trim())) ?? null,
				),
			],
		};
	}),
);

export const resolve = defineProviderOperation("resolve", (input, host) =>
	input.identifierType === "isbn"
		? hardcoverQuery(host, hardcoverQueries.bookByIsbn, { isbn: input.value }).pipe(
				Effect.map(({ editions: [edition] }) => ({
					externalId: edition ? String(edition.book_id) : null,
				})),
			)
		: Effect.fail(
				new MediaSandboxError({ message: "Hardcover resolve supports only isbn identifiers" }),
			),
);
