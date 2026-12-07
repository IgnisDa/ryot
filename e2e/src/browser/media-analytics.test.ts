import type { ReportingSelection } from "@ryot-app/contract/modules/analytics/reporting";
import { TimeZone } from "@ryot-app/contract/schema/time-zone";
import {
	mediaAnalyticsRankingRecipe,
	mediaAnalyticsRecordsRecipe,
} from "@ryot-app/media-plugin/shared/analytics-recipes";
import { Clock, Effect, Option } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import {
	analyticsSearch,
	analyticsSection,
	hasAnalyticsLocation,
} from "~/fixtures/kernel/analytics-location";
import { waitForEventProjections } from "~/fixtures/kernel/events";
import { mediaRecipes, renderMediaMessage } from "~/fixtures/plugins/media";
import { createMediaAnalyticsFixture } from "~/fixtures/plugins/media/analytics";
import {
	mediaAnalyticsInput,
	requireMediaConsumptionGroup,
	waitForMediaConsumptionReport,
} from "~/fixtures/plugins/media/consumption";
import { requirePresent } from "~/support/assertions";
import {
	activePluginIframe,
	chartVisualCases,
	colorSchemes,
	desktopViewport,
	signInThroughHostedOAuth,
	termDefinition,
} from "~/support/browser";
import { expect, it } from "~/support/effect-test";

const currentRange = "Sep 1 – 7, 2026";
const periodDates = [
	["Sep 1, 2026", "Aug 25, 2026"],
	["Sep 2, 2026", "Aug 26, 2026"],
	["Sep 3, 2026", "Aug 27, 2026"],
	["Sep 4, 2026", "Aug 28, 2026"],
	["Sep 5, 2026", "Aug 29, 2026"],
	["Sep 6, 2026", "Aug 30, 2026"],
	["Sep 7, 2026", "Aug 31, 2026"],
] satisfies ReadonlyArray<readonly [string, string]>;

const entries = (count: number) => `${count} ${count === 1 ? "entry" : "entries"}`;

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
	return { page, frame, summary, context, fixture, section, frameElement };
});

it.live("accepts Media summary and exact charts across desktop and compact themes", () =>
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
		yield* frame.getByText("· times in UTC", { exact: true }).waitFor();

		for (const [label, value] of [
			["Titles completed", /^3\s*titles$/],
			["Episodes finished", /^0\s*episodes$/],
			["Time spent", /^≥\s*0s$/],
			["Active days", /^3\s*days$/],
		] satisfies ReadonlyArray<readonly [string, RegExp]>) {
			expect(yield* termDefinition(summary, label).innerText()).toMatch(value);
		}
		expect(yield* termDefinition(summary, "Titles completed", 1).innerText()).toMatch(
			/^New\s*\+3 titles vs previous period$/,
		);
		expect(yield* termDefinition(summary, "Titles completed", 2).innerText()).toBe(
			"2 unique titles",
		);
		expect(yield* termDefinition(summary, "Active days", 2).innerText()).toBe("5 entries");
		for (const name of [
			"Pages sources: Recorded 40 pages, Estimated 60 pages",
			"Episodes sources: Recorded 1 episode, Estimated 0 episodes",
			"Time spent sources: Recorded 0s, Estimated 0s",
		]) {
			expect(yield* summary.getByRole("img", { name, exact: true }).count).toBe(1);
		}
		expect(yield* summary.getByText("1 entry without an amount", { exact: true }).count).toBe(1);
		expect(
			yield* summary.getByText("Not counted in any period: 1 undated entry.", { exact: true })
				.count,
		).toBe(1);
		expect(yield* termDefinition(summary, "Reviews").innerText()).toMatch(/^2\s*reviews$/);
		expect(yield* termDefinition(summary, "Reviews", 1).innerText()).toMatch(
			/^New\s*\+2 reviews vs previous period$/,
		);
		expect(yield* termDefinition(summary, "Rated").innerText()).toMatch(/^2\s*ratings$/);
		expect(yield* termDefinition(summary, "Average rating").innerText()).toMatch(/^40\s*\/ 100$/);
		expect(yield* termDefinition(summary, "Average rating", 1).innerText()).toBe("No comparison");
		expect(
			yield* summary.getByText("Changes compare with Aug 25 – 31, 2026.", { exact: true }).count,
		).toBe(1);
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
		expect(initialSummary).not.toContain("Infinity");
		expect(initialSummary).not.toContain("NaN");

		const chartsTab = frame.getByRole("tab", { exact: true, name: "Charts" });
		expect(yield* chartsTab.getAttribute("aria-selected")).toBe("true");
		expect(yield* frame.getByRole("tabpanel").count).toBe(1);
		expect(yield* frame.getByRole("tabpanel").getAttribute("id")).toBe(
			yield* chartsTab.getAttribute("aria-controls"),
		);
		expect(yield* frame.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(
			yield* chartsTab.getAttribute("id"),
		);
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
			.getByRole("img", { exact: true, name: `Daily activity entries · ${currentRange}` })
			.waitFor({ state: "visible" });
		for (const visualCase of chartVisualCases) {
			yield* page.setViewportSize(visualCase.viewport);
			for (const colorScheme of colorSchemes) {
				yield* page.use((nativePage) =>
					nativePage.emulateMedia({ colorScheme, reducedMotion: "reduce" }),
				);
				for (const chart of [trendChart, hourChart]) {
					yield* chart.waitForFunction(
						(image, height) => image.getBoundingClientRect().height === height,
						visualCase.chartHeight,
					);
					const bounds = Option.getOrThrowWith(
						yield* chart.boundingBox(),
						() => new Error("Expected Media chart bounds"),
					);
					expect(bounds.height).toBe(visualCase.chartHeight);
				}
				expect(
					yield* frame
						.locator("body")
						.evaluate((body) => ({
							dark: body.ownerDocument.defaultView?.matchMedia("(prefers-color-scheme: dark)")
								.matches,
							reduced: body.ownerDocument.defaultView?.matchMedia(
								"(prefers-reduced-motion: reduce)",
							).matches,
						})),
				).toEqual({ reduced: true, dark: colorScheme === "dark" });
				expect(
					yield* page.evaluate(
						() => document.documentElement.scrollWidth > document.documentElement.clientWidth,
					),
				).toBe(false);
				expect(
					yield* frame.locator("html").evaluate((html) => html.scrollWidth > html.clientWidth),
				).toBe(false);
			}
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
		for (const [date, previousDate] of periodDates) {
			const expected =
				date === "Sep 2, 2026" ? 3 : Number(date === "Sep 4, 2026" || date === "Sep 5, 2026");
			const row = activityTable.getByRole("row").filter({ hasText: date });
			expect(yield* row.getByRole("cell").nth(1).innerText()).toBe(entries(expected));
			expect(yield* row.getByRole("cell").nth(2).innerText()).toMatch(
				new RegExp(`^0 entries\\s+${previousDate}$`),
			);
		}
		const trendDrill = activityTable.getByRole("button", {
			exact: true,
			name: "View records: Sep 2, 2026 · 3 entries",
		});
		yield* trendDrill.focus();
		yield* trendDrill.press("Enter");
		const dayDialog = frame.getByRole("dialog");
		yield* dayDialog.getByText("3 records loaded", { exact: true }).waitFor();
		expect(yield* dayDialog.count).toBe(1);
		expect(
			yield* dayDialog.getByText("Activity entries · Sep 2, 2026 · Sep 2, 2026", { exact: true })
				.count,
		).toBe(1);
		expect(yield* dayDialog.innerText()).toContain(
			"Period: Sep 2, 2026 · Time zone: UTC · Active observations only",
		);
		const dayRecords = dayDialog.getByRole("table", {
			exact: true,
			name: "Media analytics records",
		});
		expect(yield* dayRecords.locator("tbody tr").count).toBe(3);
		expect(yield* dayRecords.locator("time").allTextContents()).toEqual([
			"Sep 2, 2026, 7:00 PM",
			"Sep 2, 2026, 6:00 PM",
			"2026-09-02",
		]);
		yield* page.keyboard.press("Escape");
		yield* dayDialog.waitFor({ state: "hidden" });
		expect(
			yield* trendDrill.evaluate((button) => button.ownerDocument.activeElement === button),
		).toBe(true);

		yield* frame
			.getByRole("radiogroup", { exact: true, name: "Activity entries by local hour display" })
			.getByRole("radio", { exact: true, name: "Table" })
			.click();
		const hourTable = frame.getByRole("table", {
			exact: true,
			name: "Activity entries by local hour exact values",
		});
		expect(yield* hourTable.getByRole("row").count).toBe(25);
		for (let hour = 0; hour < 24; hour += 1) {
			const label = `${String(hour).padStart(2, "0")}:00–${String((hour + 1) % 24).padStart(2, "0")}:00`;
			const expected = hour === 18 ? 2 : Number(hour === 19);
			expect(
				yield* hourTable.getByRole("row", { name: label }).getByRole("cell").nth(1).innerText(),
			).toBe(entries(expected));
		}
		yield* frame
			.getByText("Activity entries with an exact time, in UTC", { exact: true })
			.waitFor();
		const dailyDisplay = frame.getByRole("radiogroup", {
			exact: true,
			name: `Daily activity entries · ${currentRange} display`,
		});
		yield* dailyDisplay.getByRole("radio", { exact: true, name: "Table" }).click();
		expect(yield* frame.getByText(`All media types · ${currentRange}`, { exact: true }).count).toBe(
			1,
		);
		const dailyTable = frame.getByRole("table", {
			exact: true,
			name: `Daily activity entries · ${currentRange} exact values`,
		});
		expect(yield* dailyTable.locator("tbody tr").count).toBe(7);
		for (let day = 1; day <= 7; day += 1) {
			const expected = day === 2 ? 3 : Number(day === 4 || day === 5);
			expect(
				yield* dailyTable
					.getByRole("row", { name: new RegExp(`^Sep ${day}, 2026 `) })
					.getByRole("cell")
					.nth(1)
					.innerText(),
			).toBe(entries(expected));
		}
		yield* dailyDisplay.getByRole("radio", { exact: true, name: "Chart" }).click();
		yield* dailyTable.waitFor({ state: "hidden" });
		yield* activityDisplay.getByRole("radio", { exact: true, name: "Chart" }).click();
		yield* activityTable.waitFor({ state: "hidden" });
		yield* page.setViewportSize({ width: 390, height: 844 });
		yield* trendChart.waitForFunction((image) => image.getBoundingClientRect().height === 200);
		yield* dailyDisplay.getByRole("radio", { exact: true, name: "Table" }).click();
		yield* dailyTable.waitForFunction((table) => table.querySelectorAll("tbody tr").length === 7);
		const dailyDrill = dailyTable.getByRole("button", {
			exact: true,
			name: "View records: Sep 4, 2026 · 1 entry",
		});
		yield* dailyDrill.focus();
		yield* dailyDrill.tap();
		yield* dayDialog.getByText("1 record loaded", { exact: true }).waitFor();
		expect(yield* dayDialog.innerText()).toContain(
			"Period: Sep 4, 2026 · Time zone: UTC · Active observations only",
		);
		expect(
			yield* dayDialog.getByRole("link", { exact: true, name: fixture.entities.book.name }).count,
		).toBe(1);
		expect(yield* dayDialog.locator("time").getAttribute("datetime")).toBe("2026-09-04");
		yield* page.keyboard.press("Escape");
		yield* dayDialog.waitFor({ state: "hidden" });
		expect(
			yield* dailyDrill.evaluate((button) => button.ownerDocument.activeElement === button),
		).toBe(true);
		yield* page.setViewportSize(desktopViewport);
		yield* trendChart.waitForFunction((image) => image.getBoundingClientRect().height === 260);

		yield* frame.getByRole("combobox", { exact: true, name: "Show: Activity entries" }).click();
		yield* frame.getByRole("option", { exact: true, name: "Pages" }).click();
		const pagesDisplay = frame.getByRole("radiogroup", {
			exact: true,
			name: "Pages by reporting period display",
		});
		yield* pagesDisplay.getByRole("radio", { exact: true, name: "Table" }).click();
		const pagesTable = frame.getByRole("table", {
			exact: true,
			name: "Pages by reporting period exact values",
		});
		yield* pagesTable.waitFor();
		expect(
			yield* pagesTable
				.getByRole("row")
				.filter({ hasText: "Sep 2, 2026" })
				.getByRole("cell")
				.nth(1)
				.innerText(),
		).toBe("40 pages");
		expect(
			yield* pagesTable
				.getByRole("row")
				.filter({ hasText: "Sep 4, 2026" })
				.getByRole("cell")
				.nth(1)
				.innerText(),
		).toMatch(/^60 pages\s+60 pages estimated$/);
		for (const [date, previousDate] of periodDates) {
			const row = pagesTable.getByRole("row").filter({ hasText: date });
			expect(yield* row.getByRole("cell").first().innerText()).toBe(date);
			const previousCell = row.getByRole("cell").nth(2);
			expect(yield* previousCell.innerText()).toMatch(
				new RegExp(`^Not recorded\\s+${previousDate}$`),
			);
			expect(yield* previousCell.getByRole("button").count).toBe(0);
			if (date !== "Sep 2, 2026" && date !== "Sep 4, 2026") {
				expect(yield* row.getByRole("cell").nth(1).innerText()).toBe("Not recorded");
				expect(yield* row.getByRole("button").count).toBe(0);
			}
		}
		const exactPages = yield* pagesTable.innerText();
		yield* frame.getByRole("combobox", { exact: true, name: "Type: All" }).click();
		yield* frame.getByRole("option", { exact: true, name: "Book" }).click();
		expect(yield* frame.getByRole("combobox", { exact: true, name: "Show: Pages" }).count).toBe(1);
		expect(yield* pagesTable.innerText()).toBe(exactPages);
		yield* frame.getByRole("combobox", { exact: true, name: "Type: Book" }).click();
		yield* frame.getByRole("option", { exact: true, name: "All" }).click();
		yield* frame.getByRole("combobox", { exact: true, name: "Show: Pages" }).click();
		yield* frame.getByRole("option", { exact: true, name: "Time spent" }).click();
		const trendCard = frame
			.getByRole("heading", { level: 3, exact: true, name: "Activity over time" })
			.locator("xpath=ancestor::header/..");
		yield* trendCard.getByText("Nothing recorded in this period.", { exact: true }).waitFor();
		expect(yield* trendCard.getByRole("table").count).toBe(0);
		expect(
			yield* frame.getByRole("img", { exact: true, name: "Time spent by reporting period" }).count,
		).toBe(0);
		yield* frame.getByRole("combobox", { exact: true, name: "Show: Time spent" }).click();
		yield* frame.getByRole("option", { exact: true, name: "Pages" }).click();
		yield* pagesDisplay.getByRole("radio", { exact: true, name: "Chart" }).click();
		yield* pagesTable.waitFor({ state: "hidden" });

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
		yield* pagesDisplay.getByRole("radio", { exact: true, name: "Chart" }).click();
		yield* pagesTable.waitFor({ state: "hidden" });
		yield* page.goBack();
		yield* page.waitForURL((url) => hasAnalyticsLocation(url, fixture.reportingSelection, section));
		yield* frame.getByRole("combobox", { exact: true, name: "Group by: Day" }).waitFor();
		yield* freshMetric.waitFor();
		expect(yield* freshMetric.count).toBe(1);
		yield* freshMetric.click();
		yield* frame.getByRole("option", { exact: true, name: "Pages" }).click();
		yield* frame.getByRole("img", { exact: true, name: "Pages by reporting period" }).waitFor();
		yield* pagesDisplay.getByRole("radio", { exact: true, name: "Table" }).click();
		yield* pagesTable.waitForFunction((table) => table.querySelectorAll("tr").length === 8);
		expect(yield* pagesTable.innerText()).toBe(exactPages);
		expect(yield* summary.innerText()).toBe(initialSummary);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("accepts Media ranking records, real source correction, and failed refresh recovery", () =>
	Effect.gen(function* () {
		const { page, frame, summary, fixture, section } = yield* openMediaAnalytics();
		const input = {
			now: fixture.now,
			timeZone: fixture.timeZone,
			reference: fixture.reference,
			selection: fixture.reportingSelection,
		};
		const ranking = yield* mediaRecipes.execute(
			fixture.account.client,
			mediaAnalyticsRankingRecipe({ reference: input.reference }),
			mediaAnalyticsInput(input),
		);
		expect(ranking.pageInfo.hasMore).toBe(false);
		const tiedIds = [fixture.entities.book.id, fixture.entities.movie.id].sort();
		expect(
			ranking.items.map(({ entityId, activeObservations }) => ({ entityId, activeObservations })),
		).toEqual([
			...tiedIds.map((id) => ({ entityId: id, activeObservations: 2 })),
			{ activeObservations: 1, entityId: fixture.entities.anime.id },
		]);
		const records = yield* mediaRecipes.execute(
			fixture.account.client,
			mediaAnalyticsRecordsRecipe({ reference: input.reference }),
			mediaAnalyticsInput(input),
		);
		expect(records.pageInfo.hasMore).toBe(false);
		const activeSourceIds = [0, 1, 2, 3, 5].map((index) =>
			requirePresent(fixture.sourceEventIds[index], "Expected consumption source ID"),
		);
		expect(
			new Set(
				records.items
					.filter(({ contribution }) => contribution.activeObservation)
					.map(({ id }) => id),
			),
		).toEqual(new Set(activeSourceIds));
		expect(records.items.map(({ id }) => id)).not.toContain(fixture.sourceEventIds[4]);
		expect(records.items.every(({ eventType }) => eventType !== "review")).toBe(true);
		expect(new Set(records.items.map(({ id }) => id)).size).toBe(records.items.length);

		const chartsTab = frame.getByRole("tab", { exact: true, name: "Charts" });
		const rankingsTab = frame.getByRole("tab", { exact: true, name: "Rankings" });
		yield* chartsTab.focus();
		yield* chartsTab.press("ArrowRight");
		yield* rankingsTab.waitForFunction((tab) => tab.getAttribute("aria-selected") === "true");
		expect(yield* chartsTab.getAttribute("aria-selected")).toBe("false");
		expect(yield* frame.getByRole("tabpanel").count).toBe(1);
		expect(yield* frame.getByRole("tabpanel").getAttribute("id")).toBe(
			yield* rankingsTab.getAttribute("aria-controls"),
		);
		expect(yield* frame.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(
			yield* rankingsTab.getAttribute("id"),
		);
		const rankingTable = frame.getByRole("table", { exact: true, name: "Media entity rankings" });
		yield* rankingTable.waitForFunction((table) => table.querySelectorAll("tbody tr").length === 3);
		expect(yield* rankingTable.getByRole("link").allTextContents()).toEqual<unknown>(
			ranking.items.map(({ name }) => name),
		);
		for (const [entity, category, activity, titles] of [
			[fixture.entities.book, "Book", "2 entries", "1 title"],
			[fixture.entities.movie, "Movie", "2 entries", "2 titles"],
			[fixture.entities.anime, "Anime", "1 entry", "0 titles"],
		] satisfies ReadonlyArray<readonly [typeof fixture.entities.book, string, string, string]>) {
			const row = rankingTable.getByRole("row", { name: entity.name });
			expect(yield* row.getByRole("cell").allTextContents()).toEqual([
				entity.name,
				category,
				activity,
				titles,
				"0 episodes",
				"View records",
			]);
			expect(yield* row.getByRole("link").getAttribute("href")).toBe(
				`/e/${encodeURIComponent(entity.id)}`,
			);
		}
		const initialRankings = yield* rankingTable.innerText();

		const bookDrill = rankingTable.getByRole("button", {
			exact: true,
			name: `View records contributing to ${fixture.entities.book.name}`,
		});
		yield* bookDrill.click();
		const dialog = frame.getByRole("dialog");
		yield* dialog.getByText("2 records loaded", { exact: true }).waitFor();
		expect(yield* dialog.count).toBe(1);
		expect(
			yield* dialog.getByText(`${fixture.entities.book.name} · ${currentRange}`, { exact: true })
				.count,
		).toBe(1);
		expect(yield* dialog.innerText()).toContain(
			`Period: ${currentRange} · Time zone: UTC · Type: Book · Active observations only`,
		);
		const bookRecords = dialog.getByRole("table", { exact: true, name: "Media analytics records" });
		expect(yield* bookRecords.locator("tbody tr").count).toBe(2);
		for (const [date, recorded, estimated] of [
			["2026-09-02", 40, 0],
			["2026-09-04", 0, 60],
		] satisfies ReadonlyArray<readonly [string, number, number]>) {
			const row = bookRecords.locator(`tbody tr:has(time[datetime="${date}"])`);
			expect(yield* row.count).toBe(1);
			expect(yield* row.locator("time").innerText()).toBe(date);
			expect(yield* row.getByRole("link").getAttribute("href")).toBe(
				`/e/${encodeURIComponent(fixture.entities.book.id)}`,
			);
			expect(yield* row.getByRole("cell").nth(4).innerText()).toContain(
				"Frozen consumption basis: pages · total 100 · source property pages",
			);
			expect(yield* row.getByRole("cell").nth(4).innerText()).toContain(
				`Source calendar date: ${date}`,
			);
			expect(yield* row.getByRole("cell").nth(5).innerText()).toContain(
				`Pages: ${recorded} recorded · ${estimated} estimated · missing: no · superseded estimate: no`,
			);
		}
		expect(
			yield* bookRecords.getByRole("row", { name: "Source progress pages: 40 pages" }).count,
		).toBe(1);
		yield* page.keyboard.press("Escape");
		yield* dialog.waitFor({ state: "hidden" });
		expect(
			yield* bookDrill.evaluate((button) => button.ownerDocument.activeElement === button),
		).toBe(true);

		const allRecordsButton = frame.getByRole("button", { exact: true, name: "All records" });
		yield* allRecordsButton.click();
		yield* dialog.getByText(`${records.items.length} records loaded`, { exact: true }).waitFor();
		expect(yield* dialog.count).toBe(1);
		expect(yield* dialog.getByText(`All records · ${currentRange}`, { exact: true }).count).toBe(1);
		const allRecordsTable = dialog.getByRole("table", {
			exact: true,
			name: "Media analytics records",
		});
		expect(yield* allRecordsTable.locator("tbody tr").count).toBe(records.items.length);
		for (const [index, record] of records.items.entries()) {
			const row = allRecordsTable.locator("tbody tr").nth(index);
			expect(yield* row.getByRole("link").innerText()).toBe(record.name);
			expect(yield* row.getByRole("link").getAttribute("href")).toBe(
				`/e/${encodeURIComponent(record.entityId)}`,
			);
			expect(yield* row.getByRole("cell").nth(2).innerText()).toBe(
				yield* renderMediaMessage(record.eventLabel),
			);
			expect(yield* row.locator("time").getAttribute("datetime")).toBe(
				record.contribution.attribution.kind === "unknown"
					? null
					: record.contribution.attribution.value,
			);
		}
		expect(yield* allRecordsTable.getByText("Unknown date", { exact: true }).count).toBe(0);
		const reviewLabel = yield* renderMediaMessage({
			...requirePresent(records.items[0], "Expected a records item").eventLabel,
			key: "event-schema.review.name",
		});
		expect(yield* allRecordsTable.getByText(reviewLabel, { exact: true }).count).toBe(0);
		const itemCompleteLabel = yield* renderMediaMessage(
			requirePresent(
				records.items.find(({ eventType }) => eventType === "item-complete"),
				"Expected an item-complete record",
			).eventLabel,
		);
		const animeRow = allRecordsTable
			.getByRole("row", { name: fixture.entities.anime.name })
			.filter({ hasText: itemCompleteLabel });
		expect(yield* animeRow.getByRole("cell").nth(2).innerText()).toBe(itemCompleteLabel);
		expect(yield* animeRow.getByRole("cell").nth(4).innerText()).toContain(
			"Consumed item position: Ep 7",
		);
		expect(yield* animeRow.getByRole("cell").nth(5).innerText()).toContain("Title completions: 0");
		expect(yield* animeRow.getByRole("cell").nth(5).innerText()).toContain(
			"Episodes: 1 recorded · 0 estimated · missing: no",
		);
		expect(yield* animeRow.getByRole("cell").nth(5).innerText()).not.toContain("7 recorded");
		const movieZeroRow = allRecordsTable.locator(
			'tbody tr:has(time[datetime="2026-09-02T18:00:00.000Z"])',
		);
		expect(yield* movieZeroRow.getByRole("cell").nth(4).innerText()).toContain(
			"Manually recorded time: 0s",
		);
		expect(yield* movieZeroRow.getByRole("cell").nth(5).innerText()).toContain(
			"Minutes: 0 recorded · 0 estimated · missing: no",
		);
		const movieMissingRow = allRecordsTable.locator(
			'tbody tr:has(time[datetime="2026-09-05T18:00:00.000Z"])',
		);
		expect(yield* movieMissingRow.getByRole("cell").nth(5).innerText()).toContain(
			"Minutes: 0 recorded · 0 estimated · missing: yes",
		);
		yield* page.keyboard.press("Escape");
		yield* dialog.waitFor({ state: "hidden" });
		expect(
			yield* allRecordsButton.evaluate((button) => button.ownerDocument.activeElement === button),
		).toBe(true);

		const reviewsBefore = yield* summary
			.getByRole("table", { exact: true, name: "Review count and rating by media category" })
			.innerText();
		const minutesBefore = yield* summary
			.getByRole("img", { name: /^Time spent sources:/ })
			.getAttribute("aria-label");
		const episodesBefore = yield* summary
			.getByRole("img", { name: /^Episodes sources:/ })
			.getAttribute("aria-label");
		const progressId = requirePresent(
			fixture.sourceEventIds[0],
			"Expected the book progress source ID",
		);
		const progressSource = requirePresent(
			fixture.sourceEvents[0],
			"Expected the original book progress source",
		);
		yield* fixture.account.client.call((client) =>
			client.events.update({
				params: { eventId: progressId },
				payload: { properties: { remove: [], set: { progressPages: 50 } } },
			}),
		);
		yield* waitForEventProjections(fixture.account.client);
		const now = yield* Clock.currentTimeMillis;
		const corrected = yield* waitForMediaConsumptionReport(fixture.account.client, {
			...input,
			now,
		});
		const correctedBook = requireMediaConsumptionGroup(corrected, "book");
		expect(correctedBook).toMatchObject({
			pagesMissing: 0,
			pagesRecorded: 50,
			pagesEstimated: 50,
			titleCompletions: 1,
			activeObservations: 2,
		});
		expect((correctedBook.pagesRecorded ?? 0) + (correctedBook.pagesEstimated ?? 0)).toBe(100);
		for (const mediaType of ["movie", "anime"]) {
			expect(requireMediaConsumptionGroup(corrected, mediaType)).toEqual(
				requireMediaConsumptionGroup(fixture.report, mediaType),
			);
		}
		expect(corrected.previous).toEqual(fixture.report.previous);
		expect(corrected.current.reviews).toEqual(fixture.report.current.reviews);
		const correctedRecords = yield* mediaRecipes.execute(
			fixture.account.client,
			mediaAnalyticsRecordsRecipe({ reference: { ...input, now }.reference }),
			mediaAnalyticsInput({ ...input, now }),
		);
		expect(correctedRecords.items.map(({ id }) => id)).toEqual(records.items.map(({ id }) => id));
		const correctedProgress = requirePresent(
			correctedRecords.items.find(({ id }) => id === progressId),
			"Expected the corrected progress record",
		);
		expect(correctedProgress.facts).toEqual<unknown>({
			...progressSource.properties,
			progressPages: 50,
		});
		expect(correctedProgress.occurredAt).toBe(progressSource.occurredAt);
		expect(correctedProgress.contribution.pages).toMatchObject({
			recorded: 50,
			estimated: 0,
			missing: false,
		});
		expect(
			correctedRecords.items.filter(({ entityId }) => entityId !== fixture.entities.book.id),
		).toEqual(records.items.filter(({ entityId }) => entityId !== fixture.entities.book.id));

		yield* page.reload;
		yield* page.waitForURL((url) => hasAnalyticsLocation(url, fixture.reportingSelection, section));
		const refreshedFrame = activePluginIframe(page).contentFrame();
		const refreshedSummary = refreshedFrame.getByRole("region", {
			exact: true,
			name: "Media analytics summary",
		});
		yield* refreshedSummary
			.getByRole("img", {
				exact: true,
				name: "Pages sources: Recorded 50 pages, Estimated 50 pages",
			})
			.waitFor();
		expect(yield* termDefinition(refreshedSummary, "Active days").innerText()).toMatch(
			/^3\s*days$/,
		);
		expect(yield* termDefinition(refreshedSummary, "Active days", 2).innerText()).toBe("5 entries");
		expect(yield* termDefinition(refreshedSummary, "Titles completed", 2).innerText()).toBe(
			"2 unique titles",
		);
		expect(
			yield* refreshedSummary
				.getByRole("img", { name: /^Time spent sources:/ })
				.getAttribute("aria-label"),
		).toBe(minutesBefore);
		expect(
			yield* refreshedSummary
				.getByRole("img", { name: /^Episodes sources:/ })
				.getAttribute("aria-label"),
		).toBe(episodesBefore);
		expect(
			yield* refreshedSummary
				.getByRole("table", { exact: true, name: "Review count and rating by media category" })
				.innerText(),
		).toBe(reviewsBefore);
		expect(yield* termDefinition(refreshedSummary, "Average rating").innerText()).toMatch(
			/^40\s*\/ 100$/,
		);
		expect(
			yield* refreshedSummary.getByText("Not counted in any period: 1 undated entry.", {
				exact: true,
			}).count,
		).toBe(1);
		yield* refreshedFrame
			.getByRole("combobox", { exact: true, name: "Show: Activity entries" })
			.click();
		yield* refreshedFrame.getByRole("option", { exact: true, name: "Pages" }).click();
		yield* refreshedFrame
			.getByRole("radiogroup", { exact: true, name: "Pages by reporting period display" })
			.getByRole("radio", { exact: true, name: "Table" })
			.click();
		const correctedPagesTable = refreshedFrame.getByRole("table", {
			exact: true,
			name: "Pages by reporting period exact values",
		});
		yield* correctedPagesTable.waitForFunction(
			(table) => table.querySelectorAll("tr").length === 8,
		);
		expect(
			yield* correctedPagesTable
				.getByRole("row")
				.filter({ hasText: "Sep 2, 2026" })
				.getByRole("cell")
				.nth(1)
				.innerText(),
		).toBe("50 pages");
		expect(
			yield* correctedPagesTable
				.getByRole("row")
				.filter({ hasText: "Sep 4, 2026" })
				.getByRole("cell")
				.nth(1)
				.innerText(),
		).toMatch(/^50 pages\s+50 pages estimated$/);

		const refreshedRankingsTab = refreshedFrame.getByRole("tab", { exact: true, name: "Rankings" });
		yield* refreshedRankingsTab.click();
		yield* refreshedRankingsTab.waitForFunction(
			(tab) => tab.getAttribute("aria-selected") === "true",
		);
		const refreshedRankingTable = refreshedFrame.getByRole("table", {
			exact: true,
			name: "Media entity rankings",
		});
		yield* refreshedRankingTable.waitForFunction(
			(table) => table.querySelectorAll("tbody tr").length === 3,
		);
		expect(yield* refreshedRankingTable.innerText()).toBe(initialRankings);
		const refreshedBookDrill = refreshedRankingTable.getByRole("button", {
			exact: true,
			name: `View records contributing to ${fixture.entities.book.name}`,
		});
		yield* refreshedBookDrill.click();
		const refreshedDialog = refreshedFrame.getByRole("dialog");
		yield* refreshedDialog.getByText("2 records loaded", { exact: true }).waitFor();
		expect(yield* refreshedDialog.count).toBe(1);
		expect(
			yield* refreshedDialog.getByText(`${fixture.entities.book.name} · ${currentRange}`, {
				exact: true,
			}).count,
		).toBe(1);
		const correctedBookTable = refreshedDialog.getByRole("table", {
			exact: true,
			name: "Media analytics records",
		});
		for (const [date, recorded, estimated] of [
			["2026-09-02", 50, 0],
			["2026-09-04", 0, 50],
		] satisfies ReadonlyArray<readonly [string, number, number]>) {
			const row = correctedBookTable.locator(`tbody tr:has(time[datetime="${date}"])`);
			expect(yield* row.count).toBe(1);
			expect(yield* row.locator("time").innerText()).toBe(date);
			expect(yield* row.getByRole("cell").nth(4).innerText()).toContain(
				"Frozen consumption basis: pages · total 100 · source property pages",
			);
			expect(yield* row.getByRole("cell").nth(5).innerText()).toContain(
				`Pages: ${recorded} recorded · ${estimated} estimated · missing: no`,
			);
		}
		expect(
			yield* correctedBookTable.getByRole("row", { name: "Source progress pages: 50 pages" }).count,
		).toBe(1);
		expect(
			yield* correctedBookTable.getByRole("row", { name: "Source progress pages: 40 pages" }).count,
		).toBe(0);
		yield* page.keyboard.press("Escape");
		yield* refreshedDialog.waitFor({ state: "hidden" });
		expect(
			yield* refreshedBookDrill.evaluate((button) => button.ownerDocument.activeElement === button),
		).toBe(true);

		const retainedRankings = yield* refreshedRankingTable.innerText();
		yield* page.use((native) =>
			native.route("**/api/ryotql/plugin/execute", (route) => route.abort()),
		);
		yield* Effect.gen(function* () {
			yield* refreshedFrame
				.getByRole("region", { exact: true, name: "Media rankings" })
				.getByRole("button", { exact: true, name: "Refresh" })
				.click();
			yield* refreshedFrame
				.getByText("The rankings couldn't be refreshed.", { exact: true })
				.waitFor();
			expect(yield* refreshedRankingTable.innerText()).toBe(retainedRankings);
		}).pipe(
			Effect.ensuring(
				page.use((native) => native.unroute("**/api/ryotql/plugin/execute")).pipe(Effect.orDie),
			),
		);
		yield* refreshedFrame.getByRole("button", { exact: true, name: "Try again" }).click();
		yield* refreshedFrame
			.getByText("The rankings couldn't be refreshed.", { exact: true })
			.waitFor({ state: "hidden" });
		expect(yield* refreshedRankingTable.innerText()).toBe(retainedRankings);
		expect(yield* refreshedRankingsTab.getAttribute("aria-selected")).toBe("true");
		expect(
			yield* refreshedSummary.getByRole("img", {
				exact: true,
				name: "Pages sources: Recorded 50 pages, Estimated 50 pages",
			}).count,
		).toBe(1);
		expect(hasAnalyticsLocation(new URL(page.url()), fixture.reportingSelection, section)).toBe(
			true,
		);
	}).pipe(PlaywrightSpawner.withBrowser),
);
