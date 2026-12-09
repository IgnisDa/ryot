import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { numericExternalId } from "../../../lib/external-id";
import { MediaSandboxError } from "../../../lib/failures";
import { normalizeRichDescription } from "../../../lib/rich-description";
import { hardcoverQueries, hardcoverQuery, searchHardcover } from "../../../lib/vendors/hardcover";

export const search = defineProviderOperation("search", (input, host) =>
	searchHardcover(host, input, hardcoverQueries.seriesSearch, (document) =>
		document.name.trim()
			? [
					{
						title: document.name,
						externalId: document.id,
						...(document.image?.url ? { imageUrl: document.image.url } : {}),
						...(document.books_count ? { metadata: [document.books_count] as const } : {}),
					},
				]
			: [],
	),
);

export const details = defineProviderOperation("details", (input, host) =>
	Effect.gen(function* () {
		const id = yield* numericExternalId(input.externalId, "Hardcover series");
		const { series_by_pk: series } = yield* hardcoverQuery(host, hardcoverQueries.seriesDetails, {
			id,
		});
		if (!series) {
			return yield* new MediaSandboxError({ message: "Hardcover returned no series data" });
		}
		return {
			name: series.name,
			properties: {
				images: [],
				parts: series.books_count,
				sourceUrl: `https://hardcover.app/series/${series.slug}`,
				description: yield* normalizeRichDescription(series.description, "https://hardcover.app"),
			},
			relatedEntityGroups: [
				{
					direction: "outgoing" as const,
					synchronization: "authoritative" as const,
					coverage: { status: "complete" as const },
					relationshipSchemaSlug: "book-group-to-book",
					entities: series.book_series.flatMap(({ book }, index) =>
						book
							? [
									{
										externalId: String(book.id),
										providerSlug: "book.hardcover",
										name: book.title ?? "Loading...",
										relationshipProperties: { order: index + 1 },
									},
								]
							: [],
					),
				},
			],
		};
	}),
);
