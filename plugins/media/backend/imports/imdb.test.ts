import { describe, expect, it } from "bun:test";

import { anyOf } from "@ryot-app/testing/matchers";

import { catalogMessage } from "../../shared/messages.generated";
import { adaptImdbCsv } from "./imdb";

const IMDB_HEADERS = "Const,Title,Title Type";

describe("adaptImdbCsv", () => {
	it("maps watchlist rows to backlog events grouped by IMDb id", () => {
		const csv = [
			IMDB_HEADERS,
			"tt0111161,The Shawshank Redemption,Movie",
			"tt0944947,Game of Thrones,TV Series",
		].join("\n");

		const result = adaptImdbCsv(csv);

		expect(result.failures).toEqual([]);
		expect(result.entityGroups).toHaveLength(2);
		expect(result.entityGroups.map((group) => group.entityRef)).toEqual([
			{
				kind: "unresolved",
				identifierType: "imdb",
				entitySchemaSlug: "movie",
				identifierValue: "tt0111161",
				sourceLabel: "The Shawshank Redemption",
			},
			{
				kind: "unresolved",
				identifierType: "imdb",
				entitySchemaSlug: "show",
				identifierValue: "tt0944947",
				sourceLabel: "Game of Thrones",
			},
		]);
		expect(
			result.entityGroups.every((group) => group.events[0]?.eventSchemaSlug === "backlog"),
		).toBe(true);
	});

	it("imports watched history and ratings instead of backlog events", () => {
		const result = adaptImdbCsv(
			"Const,Title,Title Type,Your Rating,Date Rated\ntt0111161,The Shawshank Redemption,movie,9,2023-08-15",
		);

		expect(result.failures).toEqual([]);
		expect(result.entityGroups[0]?.collectionMemberships).toEqual([]);
		expect(result.entityGroups[0]?.events).toEqual<unknown>([
			{
				eventSchemaSlug: "complete",
				properties: { dateUnknown: true },
				occurredAt: "2023-08-15T00:00:00.000Z",
			},
			{
				eventSchemaSlug: "review",
				properties: { rating: 90 },
				occurredAt: "2023-08-15T00:00:00.000Z",
			},
		]);
	});

	it.each([1, 5, 9.5, 10])("scales rating %s and records an unknown completion date", (rating) => {
		const result = adaptImdbCsv(`Const,Title Type,Your Rating\ntt0111161,movie,${rating}`);

		expect(result.failures).toEqual([]);
		expect(result.entityGroups[0]?.events).toEqual<unknown>([
			{ occurredAt: anyOf(String), eventSchemaSlug: "complete", properties: { dateUnknown: true } },
			{
				eventSchemaSlug: "review",
				properties: { rating: rating * 10 },
				occurredAt: result.entityGroups[0]?.events[0]?.occurredAt,
			},
		]);
	});

	it.each(["2023-08-15", "2023/08/15"])("imports rated date %s without a rating", (date) => {
		const result = adaptImdbCsv(
			`Const,Title Type,Your Rating,Date Rated\ntt0944947,tvSeries,, ${date} `,
		);

		expect(result.failures).toEqual([]);
		expect(result.entityGroups[0]?.events).toEqual<unknown>([
			{
				eventSchemaSlug: "complete",
				properties: { dateUnknown: true },
				occurredAt: "2023-08-15T00:00:00.000Z",
			},
		]);
	});

	it("keeps entries with blank rating and rated date on the backlog", () => {
		const result = adaptImdbCsv("Const,Title Type,Your Rating,Date Rated\ntt0111161,movie, , ");

		expect(result.failures).toEqual([]);
		expect(result.entityGroups[0]?.events).toEqual<unknown>([
			{ properties: {}, occurredAt: anyOf(String), eventSchemaSlug: "backlog" },
		]);
	});

	it.each(["0", "11", "bad", "9stars", "Infinity"])("rejects invalid rating %s", (rating) => {
		const result = adaptImdbCsv(
			[
				"Const,Title,Title Type,Your Rating,Date Rated",
				`tt0111161,Invalid Movie,movie,${rating},2023-08-15`,
				"tt0944947,Valid Show,tvSeries,8,2023-08-15",
			].join("\n"),
		);

		expect(result.totalItems).toBe(2);
		expect(result.entityGroups).toHaveLength(1);
		expect(result.entityGroups[0]?.itemIndex).toBe(1);
		expect(result.failures).toEqual([
			{
				itemIndex: 0,
				sourceLabel: "Invalid Movie",
				sourceIdentifier: "tt0111161",
				detail: catalogMessage("import-failure.invalid-value", { field: "Your Rating" }),
			},
		]);
	});

	it.each(["not-a-date", "2023-02-29", "2023/04/31", "2023-13-01"])(
		"rejects invalid rated date %s before creating events",
		(date) => {
			const result = adaptImdbCsv(
				`Const,Title,Title Type,Your Rating,Date Rated\ntt0111161,Invalid Movie,movie,9,${date}`,
			);

			expect(result.entityGroups).toEqual([]);
			expect(result.failures).toEqual([
				{
					itemIndex: 0,
					sourceLabel: "Invalid Movie",
					sourceIdentifier: "tt0111161",
					detail: catalogMessage("import-failure.invalid-value", { field: "Date Rated" }),
				},
			]);
		},
	);

	it("records row-level failures for missing ids and unknown title types", () => {
		const csv = [IMDB_HEADERS, ",Broken Movie,Movie", "tt1234567,Odd Item,Podcast"].join("\n");

		const result = adaptImdbCsv(csv);

		expect(result.entityGroups).toEqual([]);
		expect(result.failures).toEqual([
			{
				itemIndex: 0,
				sourceLabel: "Broken Movie",
				detail: catalogMessage("import-failure.missing-value", { field: "Const" }),
			},
			{
				itemIndex: 1,
				sourceLabel: "Odd Item",
				sourceIdentifier: "tt1234567",
				detail: catalogMessage("import-failure.unsupported-type", { type: "Podcast" }),
			},
		]);
	});
});
