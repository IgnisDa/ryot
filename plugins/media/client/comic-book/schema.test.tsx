import { afterEach, describe, expect, it } from "bun:test";

import { Effect } from "@ryot-app/plugin-client-sdk/effect";
import { bindRecipe } from "@ryot-app/ryotql-recipes/test-utils";

import { comicBookRecipes } from "../../shared/comic-book-recipes";
import { decodeFlatActivity } from "../../tests/client/flat-media/activity-fixture";
import {
	decodeFlatOverview,
	FLAT_OVERVIEW_INPUT,
	flatGroupRow,
} from "../../tests/client/flat-media/overview-fixture";
import { decodeFlatPresentation } from "../../tests/client/flat-media/presentation-fixture";
import {
	decodeFlatSummary,
	FLAT_SUMMARY_INPUT,
} from "../../tests/client/flat-media/summary-fixture";
import { readyQueryResult } from "../../tests/client/query-result-fixture";
import { renderMediaScreenBody } from "../../tests/client/screen-fixture";
import { mountRyotClient } from "../../tests/client/test-support";
import { testMediaCopy } from "../../tests/client/test-text";
import { comicBookPresentationFacts, comicBookSchema, comicBookSummaryFacts } from "./schema";

const noopAdapter = { query: () => Effect.succeed({}) };

const comicBookSummary = (overrides: Record<string, unknown> = {}) =>
	decodeFlatSummary(
		bindRecipe(comicBookRecipes.summaryRecipe({ reference: FLAT_SUMMARY_INPUT.reference }), {
			entityId: FLAT_SUMMARY_INPUT.entityId,
		}),
		{ pages: 32, format: "trade-paperback", ...overrides },
	);
afterEach(() => {
	document.body.innerHTML = "";
});

describe("comic book schema", () => {
	it("lists the format and pages and drops them when unrecorded", () => {
		expect(comicBookSummaryFacts(comicBookSummary(), testMediaCopy)).toEqual([
			{ icon: "layers", label: "Format", value: "Trade paperback" },
			{ inline: true, label: "Pages", value: "32 pages", icon: "book-open" },
		]);
		expect(
			comicBookSummaryFacts(comicBookSummary({ pages: null, format: null }), testMediaCopy),
		).toEqual([]);
	});

	it("reads the format and page count on rows, hints how much was read and draws poster art", () => {
		const data = decodeFlatPresentation(comicBookRecipes, {
			pages: 32,
			schemaSlug: "comic-book",
			format: "trade-paperback",
		});

		expect(
			comicBookPresentationFacts({ ...data, pages: null, format: null }, testMediaCopy),
		).toEqual([]);
		const { unmount, container } = mountRyotClient(
			noopAdapter,
			<comicBookSchema.RowContent compact data={data} entityId="media-1" />,
		);
		expect(container.textContent).toContain("Trade paperback");
		expect(container.textContent).toContain("32 pages");
		expect(container.textContent).toContain("42% read");
		expect(container.querySelector("article > a > *")?.className).toContain("h-16 w-11");
		unmount();
	});

	it("totals pages read and marks the total as a floor when a read comic book has no page count", () => {
		const { unmount, container } = mountRyotClient(
			noopAdapter,
			<comicBookSchema.Activity
				compact
				entityId="media-1"
				refresh={() => undefined}
				state={comicBookSchema.mapActivity(
					readyQueryResult(
						decodeFlatActivity({ completionCount: 2, consumedAmount: 640, unknownAmountCount: 1 }),
					),
				)}
			/>,
		);
		expect(container.textContent).toContain("Pages");
		expect(container.textContent).toContain("640+");
		expect(container.textContent).toContain("Finished the comic book");
		unmount();
	});

	it("titles the credits as writers and artists and the group as a series", () => {
		const { unmount, container } = renderMediaScreenBody(
			comicBookSchema,
			comicBookSummary(),
			decodeFlatOverview(
				bindRecipe(comicBookRecipes.overviewRecipe({ reference: FLAT_OVERVIEW_INPUT.reference }), {
					entityId: FLAT_OVERVIEW_INPUT.entityId,
				}),
			),
		);

		expect(container.textContent).toContain("Writers & artists");
		expect(container.textContent).toContain(`Part of ${flatGroupRow.name}`);
		expect(container.textContent).toContain("View series");
		unmount();
	});
});
