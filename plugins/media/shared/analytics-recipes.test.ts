import { describe, expect, test } from "bun:test";

import { Result } from "@ryot-io/plugin-kit/effect";
import {
	castDate,
	castText,
	conditional,
	eq,
	literal,
	localDate,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { type ReportingSelection, TimeZone } from "@ryot-io/plugin-kit/schema";
import { reportingArguments } from "@ryot-io/ryotql-recipes/reporting-parameters";
import { bindRecipe, recipeResponse } from "@ryot-io/ryotql-recipes/test-utils";
import { validateRyotQLDocument } from "@ryot-io/ryotql/validator";
import { it } from "@voila.dev/effect-bun-test";

import { reportingSelectionResponse } from "../tests/client/analytics-fixture";
import { mediaAnalyticsRankingRecipe, mediaAnalyticsSummaryRecipe } from "./analytics-recipes";
import { consumptionActiveDay, consumptionValue } from "./consumption-recipes";
import { consumptionRollup } from "./consumption-rollup";

const timeZone = TimeZone.make("America/New_York");
const selection: ReportingSelection = {
	grouping: "day",
	comparison: "previous-period",
	range: { days: 30, kind: "rolling" },
};
const input = { selection, reference: { kind: "self" } } as const;
const aggregate = (items: readonly unknown[]) => ({
	items,
	type: "aggregate",
	pageInfo: { limit: 100, hasMore: false, nextCursor: null },
});
const rows = (items: readonly unknown[], nextCursor: null | string = null) => ({
	items,
	type: "rows",
	pageInfo: { limit: 100, nextCursor, hasMore: nextCursor !== null },
});
const validate = (document: Parameters<typeof validateRyotQLDocument>[0]) =>
	validateRyotQLDocument(document, { type: "user", audience: "plugin", accessClass: "standard" })
		.error;
const zeros = Object.fromEntries(consumptionRollup.measures.map(({ name }) => [name, 0]));

describe("Media analytics recipes", () => {
	test.each([false, true])("preserves decoded previous-period totals (empty: %s)", (empty) => {
		const bookName = { namespace: "plugin1", key: "entity-schema.book.name" };
		const recipe = mediaAnalyticsSummaryRecipe({ reference: input.reference });
		const types = empty
			? []
			: [{ ...zeros, activeDays: 2, mediaType: "book", distinctTitles: 1, pagesRecorded: 42 }];
		const reviews = empty
			? []
			: [{ rated: 1, reviews: 1, label: bookName, mediaType: "book", averageRating: 80 }];
		const previous = {
			reviews,
			activeDays: empty ? 0 : 2,
			types: types.map((row) => ({ ...row, label: bookName })),
		};
		const report = Result.getOrThrow(
			recipe.decode(
				recipeResponse(recipe, {
					currentTypes: aggregate([]),
					currentReviews: aggregate([]),
					previousTypes: aggregate(types),
					undated: aggregate([{ count: 0 }]),
					previousReviews: aggregate(reviews),
					labels: rows([{ slug: "book", label: bookName }]),
					currentActiveDays: aggregate([{ activeDays: 0 }]),
					processing: aggregate([{ failed: 0, pending: 0 }]),
					selection: reportingSelectionResponse(reportingArguments(selection)),
					previousActiveDays: aggregate([{ activeDays: previous.activeDays }]),
				}),
			),
		);
		expect(report.previous).toEqual<unknown>(previous);
	});
	it("keeps date-only days and excludes unknown precision from the instant calendar conversion", () => {
		const event = table("event", "source");
		const kind = castText(consumptionValue(event, "attribution", "kind"));
		expect(consumptionActiveDay(event, timeZone)).toEqual(
			conditional(
				eq(kind, literal("date")),
				castText(consumptionValue(event, "attribution", "value")),
				conditional(
					eq(kind, literal("instant")),
					localDate(castDate(consumptionValue(event, "attribution", "value")), { timeZone }),
					literal(null),
				),
			),
		);
	});
	it("ranks titles by one grouped aggregate over period rollup rows with cursor pages", () => {
		const recipe = bindRecipe(
			mediaAnalyticsRankingRecipe({
				reference: { ...input, mediaType: "show-episode", after: "opaque-ranking-cursor" }
					.reference,
			}),
			{
				...reportingArguments(selection),
				mediaType: "show-episode",
				after: "opaque-ranking-cursor",
			},
			{ now: new Date("2026-10-29T12:00:00Z"), reportingTimeZone: "America/New_York" },
		);
		const query = recipe.document.queries["ranking"];
		expect(validate(recipe.document)).toBeNull();
		expect(query?.from).toEqual(table("rollup", "analyticsRank"));
		expect(JSON.stringify(query?.where)).toContain('"amount":-29');
		expect(query?.output).toMatchObject({
			limit: 100,
			type: "aggregate",
			after: "opaque-ranking-cursor",
			orderBy: [
				{ direction: "desc", key: "activeObservations" },
				{ key: "entityId", direction: "asc" },
			],
		});
		const item = {
			name: "Parent",
			mediaType: "show",
			entityId: "parent",
			titleCompletions: 1,
			activeObservations: 0,
			episodeCompletions: 0,
		};
		const result = Result.getOrThrow(
			recipe.decode(
				recipeResponse(recipe, {
					labels: rows([
						{ slug: "show", label: { namespace: "plugin1", key: "entity-schema.show.name" } },
					]),
					ranking: {
						items: [item],
						type: "aggregate",
						pageInfo: { limit: 100, hasMore: true, nextCursor: "next-opaque" },
					},
				}),
			),
		);
		expect(result.items[0]).toEqual({
			name: "Parent",
			mediaType: "show",
			entityId: "parent",
			titleCompletions: 1,
			activeObservations: 0,
			episodeCompletions: 0,
			label: { namespace: "plugin1", key: "entity-schema.show.name" },
		});
		expect(result.pageInfo.nextCursor).toBe("next-opaque");
	});
});
