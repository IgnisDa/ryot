import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { numericExternalId } from "../../../lib/external-id";
import { MediaSandboxError } from "../../../lib/failures";
import { remoteImages } from "../../../lib/remote-images";
import { normalizeRichDescription } from "../../../lib/rich-description";
import { createRoleAccumulator, creditRoleProperties } from "../../../lib/role-accumulator";
import { hardcoverQueries, hardcoverQuery, searchHardcover } from "../../../lib/vendors/hardcover";

export const search = defineProviderOperation("search", (input, host) =>
	searchHardcover(host, input, hardcoverQueries.authorSearch, (document) =>
		document.name.trim()
			? [
					{
						title: document.name,
						externalId: document.id,
						...(document.image?.url ? { imageUrl: document.image.url } : {}),
					},
				]
			: [],
	),
);

export const details = defineProviderOperation("details", (input, host) =>
	Effect.gen(function* () {
		const id = yield* numericExternalId(input.externalId, "Hardcover author");
		const { authors_by_pk: author } = yield* hardcoverQuery(host, hardcoverQueries.authorDetails, {
			id,
		});
		if (!author) {
			return yield* new MediaSandboxError({ message: "Hardcover returned no author data" });
		}
		const books = createRoleAccumulator();
		for (const { book, contribution } of author.contributions) {
			if (book) {
				books.add({
					externalId: String(book.id),
					providerSlug: "book.hardcover",
					name: book.title ?? "Loading...",
					relationshipProperties: creditRoleProperties(
						contribution === null ? { code: "author" } : { name: contribution },
					),
				});
			}
		}
		return {
			name: author.name,
			relatedEntityGroups: [
				{
					entities: books.entities,
					direction: "outgoing" as const,
					synchronization: "additive" as const,
					relationshipSchemaSlug: "person-to-book",
					coverage: { status: "complete" as const },
				},
			],
			properties: {
				birthDate: author.born_date,
				deathDate: author.death_date,
				images: remoteImages([author.image?.url, "profile"]),
				website: author.links.find((link) => link.url)?.url ?? null,
				alternateNames: author.alternate_names.filter((name) => name.trim()),
				sourceUrl: author.slug ? `https://hardcover.app/authors/${author.slug}` : null,
				description: yield* normalizeRichDescription(author.bio, "https://hardcover.app"),
			},
		};
	}),
);
