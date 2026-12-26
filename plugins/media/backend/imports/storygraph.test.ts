import { describe, expect, it } from "bun:test";

import { catalogMessage } from "../../shared/messages.generated";
import { adaptStorygraphCsv } from "./storygraph";

const STORYGRAPH_HEADERS =
	"Title,ISBN/UID,Read Status,Read Count,Star Rating,Review,Last Date Read,Tags";

describe("adaptStorygraphCsv", () => {
	it.each([
		["0.25", 5],
		["2.5", 50],
		["5", 100],
		["0", null],
		["", null],
	])("imports a five-point rating of %s as %s", (score, rating) => {
		const result = adaptStorygraphCsv(`${STORYGRAPH_HEADERS}\nBook,9780140328721,,0,${score},,,`);
		expect(result.failures).toEqual([]);
		expect(
			result.entityGroups
				.flatMap((group) => group.events)
				.filter((event) => event.eventSchemaSlug === "review")
				.map((event) => event.properties["rating"]),
		).toEqual(rating === null ? [] : [rating]);
	});

	it("maps read count, current status, reviews, and tags to an unresolved group", () => {
		const csv = [
			STORYGRAPH_HEADERS,
			'Book One,9780140328721,currently-reading,2,4.5,Great reread,2026/02/03,"Book Club, Favorites"',
		].join("\n");

		const result = adaptStorygraphCsv(csv, "2026-03-01T09:00:00.000Z");

		expect(result.failures).toEqual([]);
		expect(result.entityGroups).toHaveLength(1);
		expect(result.entityGroups[0]?.entityRef).toMatchObject({
			kind: "unresolved",
			identifierType: "isbn",
			sourceLabel: "Book One",
			entitySchemaSlug: "book",
			identifierValue: "9780140328721",
		});
		expect(result.entityGroups[0]?.collectionMemberships).toEqual([
			{ collectionName: "Book Club" },
			{ collectionName: "Favorites" },
		]);
		expect(result.entityGroups[0]?.events).toEqual([
			{
				eventSchemaSlug: "complete",
				properties: { dateUnknown: true },
				occurredAt: "2026-02-03T00:00:00.000Z",
			},
			{
				eventSchemaSlug: "complete",
				occurredAt: "2026-02-03T00:00:00.000Z",
				properties: { calendarDate: "2026-02-03" },
			},
			{
				eventSchemaSlug: "review",
				occurredAt: "2026-02-03T00:00:00.000Z",
				properties: { rating: 90, text: "Great reread" },
			},
			{
				eventSchemaSlug: "progress",
				properties: { dateUnknown: true },
				occurredAt: "2026-03-01T09:00:00.000Z",
			},
		]);
	});

	it("maps on-hold status and records missing ISBN failures", () => {
		const csv = [
			STORYGRAPH_HEADERS,
			"Paused Book,9780140328721,on-hold,0,,,2026/02/03,",
			"Missing ISBN,,to-read,0,,,,",
		].join("\n");

		const result = adaptStorygraphCsv(csv);

		expect(result.entityGroups[0]?.events).toEqual([
			{
				eventSchemaSlug: "on_hold",
				properties: { dateUnknown: true },
				occurredAt: "2026-02-03T00:00:00.000Z",
			},
		]);
		expect(result.failures).toEqual([
			{
				itemIndex: 1,
				sourceLabel: "Missing ISBN",
				detail: catalogMessage("import-failure.missing-value", { field: "ISBN/UID" }),
			},
		]);
	});

	it("rejects non-isbn StoryGraph identifiers", () => {
		const csv = [STORYGRAPH_HEADERS, "Bad UID,abc123,to-read,0,,,,"].join("\n");

		const result = adaptStorygraphCsv(csv);

		expect(result.entityGroups).toEqual([]);
		expect(result.failures).toEqual([
			{
				itemIndex: 0,
				sourceLabel: "Bad UID",
				sourceIdentifier: "123",
				context: { isbn: "123" },
				detail: catalogMessage("import-failure.invalid-value", { field: "ISBN/UID" }),
			},
		]);
	});
});
