import { describe, expect, it } from "bun:test";

import { graphqlTestResponse } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";

import {
	makeProviderTestHost,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import { hardcoverQueries } from "../../../lib/vendors/hardcover";
import { hardcoverTestConfig } from "../../../lib/vendors/hardcover.test-support";
import provider from "./provider.sandbox";

const makeHost = makeProviderTestHost(provider.manifest, { getPluginConfig: hardcoverTestConfig });

describe("person.hardcover sandbox script", () => {
	it("emits authored books, website, alternate names and dates", () => {
		const host = makeHost(() =>
			graphqlTestResponse(hardcoverQueries.authorDetails, {
				authors_by_pk: {
					bio: "Bio.",
					name: "Jane Doe",
					slug: "jane-doe",
					death_date: null,
					born_date: "1970-01-01",
					image: { url: "https://img/j.jpg" },
					alternate_names: ["J. Doe", " ", "Janey"],
					links: [{ url: null }, { url: "https://jane.example" }],
					contributions: [
						{ contribution: "Author", book: { id: 42, title: "The Book" } },
						{ book: null, contribution: null },
					],
				},
			}),
		);
		return Effect.runPromise(
			runProviderTest("details", provider.operations.details, { externalId: "7" }, host).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("Jane Doe");
					expect(result.relatedEntityGroups).toEqual([
						{
							direction: "outgoing",
							synchronization: "additive",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "person-to-book",
							entities: [
								{
									name: "The Book",
									externalId: "42",
									providerSlug: "book.hardcover",
									relationshipProperties: { roles: ["Author"] },
								},
							],
						},
					]);
					expect(result.properties).toEqual({
						deathDate: null,
						description: "Bio.",
						birthDate: "1970-01-01",
						website: "https://jane.example",
						alternateNames: ["J. Doe", "Janey"],
						sourceUrl: "https://hardcover.app/authors/jane-doe",
					});
					expect(result.assets).toMatchObject([
						{ type: "remote", purpose: "profile", url: "https://img/j.jpg" },
					]);
				}),
			),
		);
	});
});
