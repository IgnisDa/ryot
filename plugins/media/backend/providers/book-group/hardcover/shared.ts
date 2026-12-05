import { defineProviderOperation } from "@ryot-app/plugin-backend-sdk/provider";
import { asArray, asRecord } from "@ryot-app/plugin-backend-sdk/wire";
import { Effect } from "@ryot-app/plugin-kit/effect";

import { MediaSandboxError } from "../../../lib/failures";
import { numberValue, stringValue } from "../../../lib/records";
import { normalizeRichDescription } from "../../../lib/rich-description";
import {
	getHardcoverApiKey,
	hardcoverGql,
	idValue,
	searchHardcover,
} from "../../../lib/vendors/hardcover";

export const search = defineProviderOperation("search", (input, host) =>
	searchHardcover(host, input, "series", "Hardcover GraphQL request failed", (doc) => {
		const externalId = idValue(doc?.["id"]);
		const name = stringValue(doc?.["name"]);
		if (!externalId || !name) {
			return [];
		}
		const parts = numberValue(doc?.["books_count"]);
		const image = stringValue(asRecord(doc?.["image"])?.["url"]);
		return [
			{
				externalId,
				title: name,
				...(image === null ? {} : { imageUrl: image }),
				...(parts === null ? {} : { metadata: [parts] as const }),
			},
		];
	}),
);

export const details = defineProviderOperation("details", (input, host) =>
	Effect.gen(function* () {
		const graphqlQuery = `
{
  series_by_pk(id: ${input.externalId}) {
    id
    name
    slug
    books_count
    description
    book_series(
      order_by: { position: asc }
      where: {
        book: {
          book_status_id: { _eq: "1" }, compilation: { _eq: false },
          default_physical_edition: { language_id: { _eq: 1 } }
        }
      }
    ) {
      book { id title }
    }
  }
}
`;
		const apiKey = yield* getHardcoverApiKey(host);
		const payloadValue = yield* hardcoverGql(
			host,
			{ query: graphqlQuery },
			apiKey,
			"Hardcover GraphQL request failed",
		);
		const data = asRecord(asRecord(asRecord(payloadValue)?.["data"])?.["series_by_pk"]);
		if (!data) {
			return yield* new MediaSandboxError({ message: "Hardcover returned no series data" });
		}
		const title = stringValue(data["name"]);
		if (!title) {
			return yield* new MediaSandboxError({ message: "Hardcover series is missing name" });
		}
		const bookSeries = data["book_series"];
		const relatedEntities = asArray(bookSeries).flatMap((entry, idx) => {
			const book = asRecord(asRecord(entry)?.["book"]);
			const memberId = idValue(book?.["id"]);
			if (!memberId) {
				return [];
			}
			return [
				{
					externalId: memberId,
					providerSlug: "book.hardcover",
					relationshipProperties: { order: idx + 1 },
					name: stringValue(book?.["title"]) ?? "Loading...",
				},
			];
		});
		const slug = stringValue(data["slug"]);
		return {
			name: title,
			properties: {
				images: [],
				parts: numberValue(data["books_count"]),
				sourceUrl: slug ? `https://hardcover.app/series/${slug}` : null,
				description: yield* normalizeRichDescription(data["description"], "https://hardcover.app"),
			},
			relatedEntityGroups: [
				{
					entities: relatedEntities,
					direction: "outgoing" as const,
					synchronization: "authoritative" as const,
					coverage: { status: "complete" as const },
					relationshipSchemaSlug: "book-group-to-book",
				},
			],
		};
	}),
);
