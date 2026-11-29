import { defineManifest } from "@ryot-app/plugin-backend-sdk/driver";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";
import { asArray, asRecord } from "@ryot-app/plugin-backend-sdk/wire";

import { numberValue, stringValue } from "../../../lib/records";
import { normalizeRichDescription } from "../../../lib/rich-description";
import { creditRoleProperties } from "../../../lib/role-accumulator";
import { getHardcoverApiKey, hardcoverGql, idValue } from "../../../lib/vendors/hardcover";
import { graphqlErrorMessage } from "../../../lib/vendors/http";

export const manifest = defineManifest({
	kind: "provider",
	name: "Hardcover",
	slug: "person.hardcover",
});

export const search = defineProvider({
	manifest,
	operation: "search",
	run: (input, host) =>
		getHardcoverApiKey(host).pipe(
			Effect.flatMap((apiKey) => {
				const graphqlQuery = `
query SearchHardcover($query: String!) {
  search(
    page: ${input.page},
    per_page: ${input.pageSize},
    query: $query,
    query_type: "author"
  ) {
    results
  }
}
`;
				return hardcoverGql(
					host,
					{ query: graphqlQuery, variables: { query: input.query } },
					apiKey,
					"Hardcover person search request failed",
				).pipe(
					Effect.map((payloadValue) => {
						const payload = asRecord(payloadValue);
						const resultsData = asRecord(
							asRecord(asRecord(payload?.["data"])?.["search"])?.["results"],
						);
						if (!resultsData) {
							throw new Error("Hardcover returned invalid response structure");
						}
						const found = numberValue(resultsData["found"]);
						const totalItems = found === null ? 0 : Math.max(0, Math.trunc(found));
						const hits = resultsData["hits"];
						const items = asArray(hits).flatMap((hit) => {
							const doc = asRecord(asRecord(hit)?.["document"]);
							const externalId = idValue(doc?.["id"]);
							const name = stringValue(doc?.["name"]);
							if (!doc || !externalId || !name) {
								return [];
							}
							const image = stringValue(asRecord(doc["image"])?.["url"]);
							return [{ externalId, title: name, ...(image === null ? {} : { imageUrl: image }) }];
						});
						return {
							items,
							details: {
								totalItems,
								nextPage: input.page * input.pageSize < totalItems ? input.page + 1 : null,
							},
						};
					}),
				);
			}),
		),
});

export const details = defineProvider({
	manifest,
	operation: "details",
	run: (input, host) => {
		if (!/^\d+$/.test(input.externalId)) {
			throw new Error("externalId must be a numeric Hardcover author id");
		}
		const authorId = Number(input.externalId);
		if (!Number.isSafeInteger(authorId)) {
			throw new Error("externalId must be a safe integer Hardcover author id");
		}
		const graphqlQuery = `
query GetHardcoverAuthorDetails($id: Int!) {
  authors_by_pk(id: $id) {
    id
    bio
    name
    slug
    links
    born_date
    death_date
    image { url }
    alternate_names
    contributions { contribution book { id title } }
  }
}
`;
		return getHardcoverApiKey(host).pipe(
			Effect.flatMap((apiKey) =>
				hardcoverGql(
					host,
					{ query: graphqlQuery, variables: { id: authorId } },
					apiKey,
					"Hardcover author details request failed",
				),
			),
			Effect.flatMap((payloadValue) =>
				Effect.gen(function* () {
					const payload = asRecord(payloadValue);
					const errorMessage = graphqlErrorMessage(payload);
					if (errorMessage) {
						throw new Error(`Hardcover author details GraphQL error: ${errorMessage}`);
					}
					const authorData = asRecord(asRecord(payload?.["data"])?.["authors_by_pk"]);
					if (!authorData) {
						throw new Error("Hardcover returned no author data");
					}
					const name = stringValue(authorData["name"]);
					if (!name) {
						throw new Error("Hardcover author data is missing name");
					}
					const image = stringValue(asRecord(authorData["image"])?.["url"]);
					const slug = stringValue(authorData["slug"]);
					const links = authorData["links"];
					const website =
						asArray(links)
							.map((link) => stringValue(asRecord(link)?.["url"]))
							.find((url) => url) ?? null;
					const alternateNamesValue = authorData["alternate_names"];
					const alternateNames = asArray(alternateNamesValue).flatMap((value) =>
						typeof value === "string" && value.trim() ? [value] : [],
					);
					const contributions = authorData["contributions"];
					const mediaEntities = asArray(contributions).flatMap((contribution) => {
						const contrib = asRecord(contribution);
						const book = asRecord(contrib?.["book"]);
						const bookId = idValue(book?.["id"]);
						if (!bookId) {
							return [];
						}
						const role = stringValue(contrib?.["contribution"]);
						return [
							{
								externalId: bookId,
								providerSlug: "book.hardcover",
								name: stringValue(book?.["title"]) ?? "Loading...",
								relationshipProperties: creditRoleProperties(
									role === null ? { code: "author" } : { name: role },
								),
							},
						];
					});
					return {
						name,
						relatedEntityGroups: [
							{
								entities: mediaEntities,
								direction: "outgoing" as const,
								synchronization: "additive" as const,
								relationshipSchemaSlug: "person-to-book",
								coverage: { status: "complete" as const },
							},
						],
						properties: {
							website,
							alternateNames,
							sourceUrl: slug ? `https://hardcover.app/authors/${slug}` : null,
							birthDate:
								typeof authorData["born_date"] === "string" ? authorData["born_date"] : null,
							deathDate:
								typeof authorData["death_date"] === "string" ? authorData["death_date"] : null,
							images: image
								? [{ url: image, type: "remote" as const, purpose: "profile" as const }]
								: [],
							description: yield* normalizeRichDescription(
								authorData["bio"],
								"https://hardcover.app",
							),
						},
					};
				}),
			),
		);
	},
});
