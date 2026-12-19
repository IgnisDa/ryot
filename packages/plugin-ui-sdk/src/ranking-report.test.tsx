import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { screen, within } from "@testing-library/react";

import { render } from "./i18n.test-support";
import type { PagedReportResult } from "./paged-report";
import { RankingReport } from "./ranking-report";

type Ranked = { readonly id: string; readonly name: string; readonly count: null | number };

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

const renderRanking = (rows: ReadonlyArray<Ranked>) =>
	render(
		<RankingReport
			rows={rows}
			copy={copy}
			result={loaded}
			headingLevel={2}
			title={testText("Ranked")}
			getRowId={(row) => row.id}
			caption={testText("All loaded")}
			table={{
				label: testText("Every row"),
				columns: [{ id: "name", header: "Name", cell: (row) => row.name }],
			}}
			preview={{
				title: testText("Top"),
				value: (row) => row.count,
				note: testText("By count"),
				empty: testText("No counts yet"),
				label: (row) => testText(row.name),
				formatValue: (value) => String(value),
			}}
		/>,
	);

describe("RankingReport", () => {
	it("bars the first ten rows with a value and lists every loaded row in the table", () => {
		const rows = Array.from({ length: 12 }, (_, index) => ({
			id: `row-${index}`,
			name: `Row ${index}`,
			count: index === 1 ? null : 20 - index,
		}));
		renderRanking(rows);
		expect(screen.getByRole("heading", { level: 2, name: "Ranked" })).toBeDefined();
		const bars = within(screen.getByRole("region", { name: "Top" })).getAllByRole("listitem");
		expect(bars).toHaveLength(9);
		expect(bars[0]?.textContent).toBe("Row 020");
		expect(
			within(screen.getByRole("table", { name: "Every row" })).getAllByRole("row"),
		).toHaveLength(13);
	});

	it("explains an empty preview while the table keeps the loaded rows", () => {
		renderRanking([{ id: "a", count: null, name: "Unscored" }]);
		expect(screen.getByText("No counts yet")).toBeDefined();
		expect(screen.getByRole("cell", { name: "Unscored" })).toBeDefined();
	});

	it("shows the empty copy when nothing is ranked", () => {
		renderRanking([]);
		expect(screen.getByText("Nothing ranked")).toBeDefined();
		expect(screen.queryByRole("table")).toBeNull();
	});
});
