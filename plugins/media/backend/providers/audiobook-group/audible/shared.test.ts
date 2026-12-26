import { describe, expect, it } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";

import {
	httpSuccess,
	makeProviderTestHost,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import provider from "./provider.sandbox";
import { details } from "./shared";

const makeHost = makeProviderTestHost(provider.manifest);

describe("audiobook-group.audible sandbox script", () => {
	it("orders members by their sort field and numbers them sequentially", () => {
		const host = makeHost(() =>
			httpSuccess({
				product: {
					title: "The Series",
					relationships: [
						{ sort: "2", asin: "book-b" },
						{ sort: "1", asin: "book-a" },
						{ sort: "3" },
					],
				},
			}),
		);

		return Effect.runPromise(
			runProviderTest("details", details, { externalId: "series-1" }, host).pipe(
				Effect.map((result) => {
					expect(result.name).toBe("The Series");
					expect(result.relatedEntityGroups).toEqual([
						{
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "audiobook-group-to-audiobook",
							entities: [
								{
									name: "Loading...",
									externalId: "book-a",
									providerSlug: "audiobook.audible",
									relationshipProperties: { order: 1 },
								},
								{
									name: "Loading...",
									externalId: "book-b",
									providerSlug: "audiobook.audible",
									relationshipProperties: { order: 2 },
								},
							],
						},
					]);
					expect(result.properties).toEqual({
						parts: 2,
						images: [],
						description: null,
						sourceUrl: "https://www.audible.com/series/series-1/The Series",
					});
				}),
			),
		);
	});
});
