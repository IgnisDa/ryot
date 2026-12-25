import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { screen, within } from "@testing-library/react";

import { render } from "./i18n.test-support";
import type { PagedReportResult } from "./paged-report";
import { RankingReport } from "./ranking-report";

const loaded: PagedReportResult = {
	pages: [{}],
	isError: false,
	operation: null,
	isFetching: false,
	hasNextPage: false,
	errorOperation: null,
	retry: () => undefined,
	refetch: () => undefined,
	isFetchingNextPage: false,
	fetchNextPage: () => undefined,
};

const copy = {
	loading: testText("Loading"),
	refresh: testText("Refresh"),
	loadFailed: testText("Failed"),
	showMore: testText("Show more"),
	tryAgain: testText("Try again"),
	empty: testText("Nothing ranked"),
	refreshing: testText("Refreshing"),
	appendFailed: testText("More failed"),
	refreshFailed: testText("Refresh failed"),
};

describe("RankingReport", () => {
	it("lists every loaded row by value, with unknown values last, and opens the row chosen", () => {
		const opened: string[] = [];
		render(
			<RankingReport
				copy={copy}
				result={loaded}
				headingLevel={2}
				title={testText("Ranked")}
				caption={testText("All loaded")}
				listLabel={testText("Every row")}
				formatValue={(value) => (value === null ? "Unknown" : String(value))}
				rows={Array.from({ length: 12 }, (_, index) => ({
					key: `row-${index}`,
					detail: testText("2 workouts"),
					label: testText(`Row ${index}`),
					value: index === 1 ? null : 20 - index,
					onOpen: () => opened.push(`row-${index}`),
				}))}
			/>,
		);
		expect(screen.getByRole("heading", { level: 2, name: "Ranked" })).toBeDefined();
		const rows = within(screen.getByRole("list", { name: "Every row" })).getAllByRole("button");
		expect(rows).toHaveLength(12);
		expect(rows[1]?.textContent).toBe("Row 2182 workouts");
		expect(rows[11]?.textContent).toBe("Row 1Unknown2 workouts");
		rows[1]?.click();
		expect(opened).toEqual(["row-2"]);
	});
});
