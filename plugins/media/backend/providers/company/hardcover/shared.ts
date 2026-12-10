import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { numericExternalId } from "../../../lib/external-id";
import { MediaSandboxError } from "../../../lib/failures";
import { createRoleAccumulator } from "../../../lib/role-accumulator";
import { hardcoverQueries, hardcoverQuery, searchHardcover } from "../../../lib/vendors/hardcover";

export const search = defineProviderOperation("search", (input, host) =>
	searchHardcover(host, input, hardcoverQueries.publisherSearch, (document) =>
		document.name.trim() ? [{ title: document.name, externalId: document.id }] : [],
	),
);

export const details = defineProviderOperation("details", (input, host) =>
	Effect.gen(function* () {
		const id = yield* numericExternalId(input.externalId, "Hardcover publisher");
		const { publishers_by_pk: publisher } = yield* hardcoverQuery(
			host,
			hardcoverQueries.publisherDetails,
			{ id },
		);
		if (!publisher?.name) {
			return yield* new MediaSandboxError({ message: "Hardcover returned no publisher data" });
		}
		const books = createRoleAccumulator();
		for (const { book } of publisher.editions) {
			books.add({
				externalId: String(book.id),
				providerSlug: "book.hardcover",
				name: book.title ?? "Loading...",
				relationshipProperties: { roles: [], roleCodes: ["publisher"] },
			});
		}
		return {
			name: publisher.name,
			properties: {
				images: [],
				alternateNames: [],
				sourceUrl: `https://hardcover.app/publishers/${publisher.slug}`,
			},
			relatedEntityGroups: [
				{
					entities: books.entities,
					direction: "outgoing" as const,
					synchronization: "additive" as const,
					relationshipSchemaSlug: "company-to-book",
					coverage: { status: "complete" as const },
				},
			],
		};
	}),
);
