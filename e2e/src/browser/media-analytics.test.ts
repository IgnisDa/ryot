import type { ReportingSelection } from "@ryot-io/contract/modules/analytics/reporting";
import { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { Clock, Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import {
	analyticsSearch,
	analyticsSection,
	hasAnalyticsLocation,
} from "~/fixtures/kernel/analytics-location";
import { waitForEventProjections } from "~/fixtures/kernel/events";
import { createMediaAnalyticsFixture } from "~/fixtures/plugins/media/analytics";
import { waitForMediaConsumptionReport } from "~/fixtures/plugins/media/consumption";
import { requirePresent } from "~/support/assertions";
import {
	activePluginIframe,
	chartVisualCases,
	desktopViewport,
	signInThroughHostedOAuth,
	termDefinition,
} from "~/support/browser";
import { expect, it } from "~/support/effect-test";

const currentRange = "Sep 1 – 7, 2026";

const openMediaAnalytics = Effect.fn("openMediaAnalytics")(function* () {
	const fixture = yield* createMediaAnalyticsFixture();
	const section = analyticsSection(fixture.reference.pluginId, "media");
	const search = analyticsSearch(fixture.reportingSelection, { section });
	const browser = yield* Playwright.Browser;
	const context = yield* browser.newContext({
		hasTouch: true,
		viewport: desktopViewport,
		timezoneId: "America/New_York",
	});
	const page = yield* context.newPage;
	yield* signInThroughHostedOAuth(page, fixture.account.email, fixture.account.password, {
		entryPath: `/v/k/analytics?${search}`,
	});
	yield* page.waitForURL((url) => hasAnalyticsLocation(url, fixture.reportingSelection, section));
	const frameElement = activePluginIframe(page);
	const frame = frameElement.contentFrame();
	yield* frame
		.getByRole("heading", { level: 1, exact: true, name: "Analytics" })
		.waitFor({ state: "visible" });
	const summary = frame.getByRole("region", { exact: true, name: "Media analytics summary" });
	yield* termDefinition(summary, "Active days").getByText("3", { exact: true }).waitFor();
	return { page, frame, summary, fixture, section, frameElement };
});

it.live("accepts Media summary and exact charts on desktop and compact viewports", () =>
	Effect.gen(function* () {
		const { page, frame, summary, fixture, section, frameElement } = yield* openMediaAnalytics();
		expect(yield* page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe(
			"America/New_York",
		);
		expect<string>(fixture.timeZone).toBe(TimeZone.make("UTC"));
		expect(yield* frameElement.count).toBe(1);
		expect(yield* frameElement.getAttribute("src")).toBeNull();
		expect(yield* frameElement.getAttribute("srcdoc")).not.toBeNull();
		expect(yield* frameElement.getAttribute("sandbox")).toBe("allow-scripts");
		expect(yield* frame.getByRole("heading", { level: 1 }).count).toBe(1);
		expect(yield* summary.getByRole("heading", { level: 1 }).count).toBe(0);
		expect(yield* page.getByRole("heading", { level: 1, name: "Analytics" }).count).toBe(0);
		yield* frame.getByText("Times in UTC.", { exact: true }).waitFor();

		for (const [label, value] of [
			["Titles completed", /^2\s*titles$/],
			["Episodes finished", /^0\s*episodes$/],
			["Time spent", /^≥\s*0s$/],
			["Active days", /^3\s*days$/],
		] satisfies ReadonlyArray<readonly [string, RegExp]>) {
			expect(yield* termDefinition(summary, label).innerText()).toMatch(value);
		}
		expect(yield* termDefinition(summary, "Titles completed", 2).innerText()).toBe(
			"3 times completed",
		);
		expect(yield* termDefinition(summary, "Active days", 2).innerText()).toBe("5 entries");
		for (const name of [
			"Pages sources: Recorded 40 pages and Estimated 60 pages",
			"Episodes sources: Recorded 1 episode and Estimated 0 episodes",
			"Time spent sources: Recorded 0s and Estimated 0s",
		]) {
			expect(yield* summary.getByRole("img", { name, exact: true }).count).toBe(1);
		}
		expect(yield* termDefinition(summary, "Reviews").innerText()).toMatch(/^2\s*reviews$/);
		expect(yield* termDefinition(summary, "Average rating").innerText()).toMatch(/^40\s*\/ 100$/);
		const reviewTable = summary.getByRole("table", {
			exact: true,
			name: "Review count and rating by media category",
		});
		expect(
			yield* reviewTable.getByRole("row", { name: "Book" }).getByRole("cell").allTextContents(),
		).toEqual(["1", "1", "0 / 100"]);
		expect(
			yield* reviewTable.getByRole("row", { name: "Movie" }).getByRole("cell").nth(2).innerText(),
		).toBe("80 / 100");
		const initialSummary = yield* summary.innerText();

		const trendChart = frame.getByRole("img", {
			exact: true,
			name: "Activity entries by reporting period",
		});
		const hourChart = frame.getByRole("img", {
			exact: true,
			name: "Activity entries by local hour",
		});
		yield* trendChart.waitFor({ state: "visible" });
		yield* hourChart.waitFor({ state: "visible" });
		yield* frame
			.getByRole("img", { exact: true, name: `Daily activity entries for ${currentRange}` })
			.waitFor({ state: "visible" });
		for (const visualCase of chartVisualCases) {
			yield* page.setViewportSize(visualCase.viewport);
			expect(
				yield* page.evaluate(
					() => document.documentElement.scrollWidth > document.documentElement.clientWidth,
				),
			).toBe(false);
			expect(
				yield* frame.locator("html").evaluate((html) => html.scrollWidth > html.clientWidth),
			).toBe(false);
		}

		yield* page.setViewportSize(desktopViewport);
		const activityDisplay = frame.getByRole("radiogroup", {
			exact: true,
			name: "Activity entries by reporting period display",
		});
		yield* activityDisplay.getByRole("radio", { exact: true, name: "Table" }).click();
		const activityTable = frame.getByRole("table", {
			exact: true,
			name: "Activity entries by reporting period exact values",
		});
		yield* activityTable.waitForFunction((table) => table.querySelectorAll("tr").length === 8);
		const trendDrill = activityTable.getByRole("button", {
			exact: true,
			name: "View records: Sep 2, 2026 · 3 entries",
		});
		yield* trendDrill.focus();
		yield* trendDrill.press("Enter");
		const dayDialog = frame.getByRole("dialog");
		yield* dayDialog.getByText("3 records", { exact: true }).waitFor();
		expect(yield* dayDialog.count).toBe(1);
		expect(
			yield* dayDialog.getByRole("heading", { exact: true, name: "Activity entries" }).count,
		).toBe(1);
		expect(yield* dayDialog.innerText()).toContain("Sep 2, 2026\nWith activity only");
		const dayRecords = dayDialog.getByRole("table", {
			exact: true,
			name: "Media analytics records",
		});
		expect(yield* dayRecords.locator("tbody tr").count).toBe(3);
		expect(yield* dayRecords.locator("time").allTextContents()).toEqual([
			"Sep 2, 2026, 7:00 PM",
			"Sep 2, 2026, 6:00 PM",
			"Sep 2, 2026",
		]);
		yield* page.keyboard.press("Escape");
		yield* dayDialog.waitFor({ state: "hidden" });

		yield* page.setViewportSize({ width: 390, height: 844 });
		const dailyDisplay = frame.getByRole("radiogroup", {
			exact: true,
			name: `Daily activity entries for ${currentRange} display`,
		});
		const dailyTable = frame.getByRole("table", {
			exact: true,
			name: `Daily activity entries for ${currentRange} exact values`,
		});
		yield* dailyDisplay.getByRole("radio", { exact: true, name: "Table" }).click();
		yield* dailyTable.waitForFunction((table) => table.querySelectorAll("tbody tr").length === 7);
		const dailyDrill = dailyTable.getByRole("button", {
			exact: true,
			name: "View records: Sep 4, 2026 · 1 entry",
		});
		yield* dailyDrill.focus();
		yield* dailyDrill.tap();
		yield* dayDialog.getByText("1 record", { exact: true }).waitFor();
		expect(yield* dayDialog.innerText()).toContain("Sep 4, 2026\nWith activity only");
		expect(
			yield* dayDialog.getByRole("link", { exact: true, name: fixture.entities.book.name }).count,
		).toBe(1);
		expect(yield* dayDialog.locator("time").getAttribute("datetime")).toBe("2026-09-04");
		yield* page.keyboard.press("Escape");
		yield* dayDialog.waitFor({ state: "hidden" });
		yield* page.setViewportSize(desktopViewport);

		const weekSelection: ReportingSelection = { ...fixture.reportingSelection, grouping: "week" };
		yield* frame.getByRole("combobox", { exact: true, name: "Group by: Day" }).click();
		yield* frame.getByRole("option", { exact: true, name: "Week" }).click();
		yield* page.waitForURL((url) => hasAnalyticsLocation(url, weekSelection, section));
		yield* frame.getByRole("combobox", { exact: true, name: "Group by: Week" }).waitFor();
		const freshMetric = frame.getByRole("combobox", {
			exact: true,
			name: "Show: Activity entries",
		});
		yield* freshMetric.waitFor();
		expect(yield* freshMetric.count).toBe(1);
		yield* freshMetric.click();
		yield* frame.getByRole("option", { exact: true, name: "Pages" }).click();
		yield* frame.getByRole("img", { exact: true, name: "Pages by reporting period" }).waitFor();
		const pagesDisplay = frame.getByRole("radiogroup", {
			exact: true,
			name: "Pages by reporting period display",
		});
		const pagesTable = frame.getByRole("table", {
			exact: true,
			name: "Pages by reporting period exact values",
		});
		yield* pagesDisplay.getByRole("radio", { exact: true, name: "Table" }).click();
		yield* pagesTable.waitForFunction((table) => table.querySelectorAll("tr").length === 3);
		expect(
			yield* pagesTable
				.getByRole("row")
				.filter({ hasText: "Week of Aug 30, 2026" })
				.getByRole("cell")
				.nth(1)
				.innerText(),
		).toMatch(/^100 pages\s+60 pages estimated$/);
		expect(yield* summary.innerText()).toBe(initialSummary);
		yield* page.goBack();
		yield* page.waitForURL((url) => hasAnalyticsLocation(url, fixture.reportingSelection, section));
		yield* frame.getByRole("combobox", { exact: true, name: "Group by: Day" }).waitFor();
		yield* freshMetric.waitFor();
		expect(yield* summary.innerText()).toBe(initialSummary);

		const rolling: ReportingSelection = {
			...fixture.reportingSelection,
			range: { days: 7, kind: "rolling" },
		};
		yield* frame.getByRole("combobox", { exact: true, name: "Range: Custom dates" }).click();
		yield* frame.getByRole("option", { exact: true, name: "Last 7 days" }).click();
		yield* page.waitForURL((url) => hasAnalyticsLocation(url, rolling, section));
		yield* page.reload();
		yield* frame.getByRole("combobox", { exact: true, name: "Range: Last 7 days" }).waitFor();
		yield* summary.waitFor();
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("shows corrected Media sources in the summary and ranking records after reload", () =>
	Effect.gen(function* () {
		const { page, frame, summary, fixture, section } = yield* openMediaAnalytics();
		const rankingsTab = frame.getByRole("tab", { exact: true, name: "Rankings" });
		yield* rankingsTab.click();
		const rankingTable = frame.getByRole("table", { exact: true, name: "Title rankings" });
		yield* rankingTable.waitForFunction((table) => table.querySelectorAll("tbody tr").length === 3);
		const initialRankings = yield* rankingTable.innerText();

		const bookDrill = rankingTable.getByRole("button", {
			exact: true,
			name: `View records contributing to ${fixture.entities.book.name}`,
		});
		yield* bookDrill.click();
		const dialog = frame.getByRole("dialog");
		yield* dialog.getByText("2 records", { exact: true }).waitFor();
		expect(
			yield* dialog.getByRole("heading", { exact: true, name: fixture.entities.book.name }).count,
		).toBe(1);
		expect(yield* dialog.innerText()).toContain(`${currentRange}\nType: Book\nWith activity only`);
		const bookRecords = dialog.getByRole("table", { exact: true, name: "Media analytics records" });
		expect(yield* bookRecords.locator("tbody tr").count).toBe(2);
		for (const [date, dateLabel, details, amount] of [
			["2026-09-02", "Sep 2, 2026", "Position: Page 40", "Pages: 40 recorded"],
			["2026-09-04", "Sep 4, 2026", "Estimated from: 100 pages", "Pages: 60 estimated"],
		] satisfies ReadonlyArray<readonly [string, string, string, string]>) {
			const row = bookRecords.locator(`tbody tr:has(time[datetime="${date}"])`);
			expect(yield* row.count).toBe(1);
			expect(yield* row.locator("time").innerText()).toBe(dateLabel);
			expect(yield* row.getByRole("link").getAttribute("href")).toBe(
				`/e/${encodeURIComponent(fixture.entities.book.id)}`,
			);
			expect((yield* row.getByRole("cell").nth(4).innerText()).split("\n")).toContain(details);
			expect((yield* row.getByRole("cell").nth(5).innerText()).split("\n")).toContain(amount);
		}
		expect(yield* bookRecords.getByRole("row", { name: "Position: Page 40" }).count).toBe(1);
		yield* page.keyboard.press("Escape");
		yield* dialog.waitFor({ state: "hidden" });

		const progressId = requirePresent(
			fixture.sourceEventIds[0],
			"Expected the book progress source ID",
		);
		yield* fixture.account.client.call((client) =>
			client.events.update({
				params: { eventId: progressId },
				payload: { properties: { remove: [], set: { position: { position: 50, unit: "pages" } } } },
			}),
		);
		yield* waitForEventProjections(fixture.account.client);
		const now = yield* Clock.currentTimeMillis;
		yield* waitForMediaConsumptionReport(fixture.account.client, {
			now,
			timeZone: fixture.timeZone,
			reference: fixture.reference,
			selection: fixture.reportingSelection,
		});

		yield* page.reload();
		yield* page.waitForURL((url) => hasAnalyticsLocation(url, fixture.reportingSelection, section));
		yield* summary
			.getByRole("img", {
				exact: true,
				name: "Pages sources: Recorded 50 pages and Estimated 50 pages",
			})
			.waitFor();
		yield* rankingsTab.click();
		yield* rankingTable.waitForFunction((table) => table.querySelectorAll("tbody tr").length === 3);
		expect(yield* rankingTable.innerText()).toBe(initialRankings);
		yield* bookDrill.click();
		yield* dialog.getByText("2 records", { exact: true }).waitFor();
		for (const [date, amount] of [
			["2026-09-02", "Pages: 50 recorded"],
			["2026-09-04", "Pages: 50 estimated"],
		] satisfies ReadonlyArray<readonly [string, string]>) {
			const row = bookRecords.locator(`tbody tr:has(time[datetime="${date}"])`);
			expect(yield* row.count).toBe(1);
			expect((yield* row.getByRole("cell").nth(5).innerText()).split("\n")).toContain(amount);
		}
		expect(yield* bookRecords.getByRole("row", { name: "Position: Page 50" }).count).toBe(1);
		expect(yield* bookRecords.getByRole("row", { name: "Position: Page 40" }).count).toBe(0);
	}).pipe(PlaywrightSpawner.withBrowser),
);
