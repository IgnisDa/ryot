import { describe, expect, it } from "bun:test";

import { anyOf } from "@ryot-app/testing/matchers";

import { catalogMessage } from "../../shared/messages.generated";
import { adaptHardcoverCsv } from "./hardcover";

const HARDCOVER_HEADERS =
	"Title,Status,Hardcover Book ID,Lists,Date Started,Date Finished,Rating,Review,Review Contains Spoilers,Review Date,Owned";

describe("adaptHardcoverCsv", () => {
	it.each([
		["0.5", 10],
		["2.5", 50],
		["5", 100],
		["0", null],
		["", null],
	])("imports a five-point rating of %s as %s", (score, rating) => {
		const result = adaptHardcoverCsv(`${HARDCOVER_HEADERS}\nBook,,1001,,,,${score},,,,`);
		expect(result.failures).toEqual([]);
		expect(
			result.entityGroups
				.flatMap((group) => group.events)
				.filter((event) => event.eventSchemaSlug === "review")
				.map((event) => event.properties["rating"]),
		).toEqual(rating === null ? [] : [rating]);
	});

	it("maps historical lifecycle events, review details, and collections", () => {
		const csv = [
			HARDCOVER_HEADERS,
			'Book One,Read,1001,"Book Club (#4), Favorites",2026-03-01,2026-03-07,4.5,Excellent,true,2026-03-08T10:30:00Z,true',
		].join("\n");

		const result = adaptHardcoverCsv(csv);

		expect(result.failures).toEqual([]);
		expect(result.entityGroups).toHaveLength(1);
		expect(result.entityGroups[0]).toMatchObject({
			copies: [{ details: {}, sourceId: "1001", source: "hardcover" }],
			collectionMemberships: [{ collectionName: "Book Club" }, { collectionName: "Favorites" }],
			entityRef: { externalId: "1001", entitySchemaSlug: "book", providerSlug: "book.hardcover" },
		});
		expect(result.entityGroups[0]?.events).toEqual<unknown>([
			{
				eventSchemaSlug: "complete",
				occurredAt: "2026-03-07T00:00:00.000Z",
				properties: { calendarDate: "2026-03-07", startedOn: "2026-03-01T00:00:00.000Z" },
			},
			{
				eventSchemaSlug: "review",
				occurredAt: "2026-03-08T10:30:00.000Z",
				properties: { rating: 90, isSpoiler: true, text: "Excellent" },
			},
		]);
	});

	it("maps backlog status and records missing hardcover identifiers", () => {
		const csv = [
			HARDCOVER_HEADERS,
			"Queued Book,Want to Read,1002,,,,,,,false",
			"Broken Book,Read,,,,,,,,false",
		].join("\n");

		const result = adaptHardcoverCsv(csv);

		expect(result.entityGroups[0]?.events).toEqual<unknown>([
			{ properties: {}, occurredAt: anyOf(String), eventSchemaSlug: "backlog" },
		]);
		expect(result.failures).toEqual([
			{
				itemIndex: 1,
				sourceLabel: "Broken Book",
				detail: catalogMessage("import-failure.missing-value", { field: "Hardcover Book ID" }),
			},
		]);
	});

	it("rejects non-numeric hardcover ids during transformation", () => {
		const csv = [HARDCOVER_HEADERS, "Broken Book,Read,book_3,,,,,,,,false"].join("\n");

		const result = adaptHardcoverCsv(csv);

		expect(result.entityGroups).toEqual([]);
		expect(result.failures).toEqual([
			{
				itemIndex: 0,
				sourceIdentifier: "book_3",
				sourceLabel: "Broken Book",
				detail: catalogMessage("import-failure.invalid-value", { field: "Hardcover Book ID" }),
			},
		]);
	});
});
