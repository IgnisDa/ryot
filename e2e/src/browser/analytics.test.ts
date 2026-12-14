import { ReportingSelection } from "@ryot-io/contract/modules/analytics/reporting";
import { Effect, Schema } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { installAnalyticsContribution } from "~/fixtures/kernel/analytics-contributions";
import {
	analyticsSearch,
	analyticsSection,
	hasAnalyticsSelection,
} from "~/fixtures/kernel/analytics-location";
import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { listInstalledPlugins, updatePluginState } from "~/fixtures/kernel/plugins";
import { pollUntil } from "~/fixtures/kernel/polling";
import { activePluginIframe, signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";

const hasAnalyticsLocation = (
	url: URL,
	selection: ReportingSelection,
	search: Readonly<Record<string, string>>,
) => {
	const expected = analyticsSearch(selection, search);
	return (
		url.origin === getFrontendUrl() &&
		hasAnalyticsSelection(url, selection) &&
		url.searchParams.size === expected.size &&
		[...expected].every(([key, value]) => url.searchParams.get(key) === value)
	);
};

const decodeReportingSelection = Schema.decodeUnknownEffect(
	Schema.fromJsonString(ReportingSelection),
);
const equivalentReportingSelections = Schema.toEquivalence(ReportingSelection);

const expectReportingSelection = Effect.fn(function* (
	frame: Playwright.FrameLocator,
	selection: ReportingSelection,
) {
	expect(
		yield* pollUntil(
			"contributor reporting selection",
			frame
				.getByTestId("analytics-selection")
				.textContent()
				.pipe(
					Effect.flatMap(decodeReportingSelection),
					Effect.map((current) =>
						equivalentReportingSelections(current, selection) ? current : null,
					),
				),
			30_000,
		),
	).toEqual(selection);
});

const createAccountWithoutContributors = Effect.fn(function* () {
	const account = yield* createAuthenticatedClient();
	for (const installation of yield* listInstalledPlugins(account.client)) {
		yield* updatePluginState(account.client, installation.installationId, { isHidden: true });
	}
	return account;
});

const expectEmptyAnalytics = Effect.fn(function* (page: Playwright.Page) {
	const frame = activePluginIframe(page);
	yield* frame
		.contentFrame()
		.getByRole("heading", { level: 1, exact: true, name: "Analytics" })
		.waitFor({ state: "visible" });
	yield* frame
		.contentFrame()
		.getByText("No analytics available", { exact: true })
		.waitFor({ state: "visible" });
});

it.live("opens kernel Analytics from global saved views and command-center keyboard search", () =>
	Effect.gen(function* () {
		const { email, password } = yield* createAccountWithoutContributors();
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 900 } });
		yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/v/k/calendar" });
		yield* page.waitForURL(`${getFrontendUrl()}/v/k/calendar`);

		const savedViews = page.getByTestId("desktop-sidebar");
		yield* savedViews.getByText("More pages", { exact: true }).click();
		const analytics = savedViews.getByRole("link", { exact: true, name: "Analytics" });
		yield* analytics.waitFor({ state: "visible" });
		expect(yield* analytics.getAttribute("href")).toBe("/v/k/analytics");
		yield* analytics.focus();
		yield* page.keyboard.press("Enter");
		yield* page.waitForURL(`${getFrontendUrl()}/v/k/analytics`);
		yield* expectEmptyAnalytics(page);

		const frame = activePluginIframe(page);
		expect(yield* frame.count).toBe(1);
		expect(yield* frame.getAttribute("src")).toBeNull();
		expect(yield* frame.getAttribute("srcdoc")).not.toBeNull();
		expect(yield* frame.getAttribute("sandbox")).toBe("allow-scripts");
		expect(
			yield* page.getByRole("heading", { level: 1, exact: true, name: "Analytics" }).count,
		).toBe(0);
		const realm = yield* frame
			.contentFrame()
			.locator("body")
			.evaluate(() => {
				let parentReadable = true;
				try {
					parent.document.querySelector("html");
				} catch {
					parentReadable = false;
				}
				return { parentReadable, origin: self.origin };
			});
		expect(realm).toEqual({ origin: "null", parentReadable: false });

		yield* savedViews.getByRole("link", { exact: true, name: "History" }).click();
		yield* page.getByRole("link", { exact: true, name: "Calendar" }).click();
		yield* page.waitForURL(`${getFrontendUrl()}/v/k/calendar`);
		const calendar = activePluginIframe(page).contentFrame();
		yield* calendar.getByRole("heading", { level: 1, exact: true, name: "Calendar" }).waitFor();
		yield* calendar.locator("body").click();
		const modifier = yield* page.evaluate(() =>
			/Mac|iPhone|iPad/.test(navigator.platform) ? "Meta" : "Control",
		);
		yield* page.keyboard.press(`${modifier}+K`);
		const commandCenter = page.getByRole("dialog", { name: "Command center" });
		yield* commandCenter.waitFor({ state: "visible" });
		const search = commandCenter.getByRole("combobox", { name: "Search commands" });
		yield* search.fill("Analytics");
		const result = commandCenter.getByRole("option", { exact: true, name: "Analytics" });
		yield* result.waitFor({ state: "visible" });
		yield* result.waitForFunction(
			(option) =>
				option.ownerDocument.activeElement?.getAttribute("aria-activedescendant") === option.id,
		);
		yield* page.keyboard.press("Enter");
		yield* commandCenter.waitFor({ state: "hidden" });
		yield* page.waitForURL(`${getFrontendUrl()}/v/k/analytics`);
		yield* expectEmptyAnalytics(page);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live(
	"isolates private contributor failures, shares controls and Back, and explicitly reloads catalog changes",
	() =>
		Effect.gen(function* () {
			const { email, client, password } = yield* createAccountWithoutContributors();
			const installed = yield* installAnalyticsContribution(client);
			const browser = yield* Playwright.Browser;
			const page = yield* browser.newPage({ viewport: { width: 1280, height: 900 } });
			const activitySection = analyticsSection(installed.pluginId, "activity");
			const failureSection = analyticsSection(installed.pluginId, "failure");
			const search = new URLSearchParams({ section: activitySection });
			yield* signInThroughHostedOAuth(page, email, password, {
				entryPath: `/v/k/analytics?${search}`,
			});
			const frame = activePluginIframe(page).contentFrame();
			yield* frame.getByRole("heading", { exact: true, name: "activity-initial" }).waitFor();
			expect(yield* frame.getByTestId("analytics-owner").textContent()).toBe(installed.pluginId);
			expect(yield* frame.locator("html").getAttribute("data-mounted-failure")).toBeNull();
			yield* frame.getByRole("combobox", { exact: true, name: "Range: Last 30 days" }).click();
			yield* frame.getByRole("option", { exact: true, name: "Last 7 days" }).click();
			const sevenDaySelection: ReportingSelection = {
				grouping: "auto",
				comparison: "previous-period",
				range: { days: 7, kind: "rolling" },
			};
			yield* page.waitForURL((url) =>
				hasAnalyticsLocation(url, sevenDaySelection, { section: activitySection }),
			);
			yield* frame.getByRole("heading", { exact: true, name: "activity-initial" }).waitFor();
			yield* expectReportingSelection(frame, sevenDaySelection);
			yield* frame.getByRole("combobox", { exact: true, name: "Compare: Previous period" }).click();
			yield* frame.getByRole("option", { exact: true, name: "Off" }).click();
			const unComparedSelection: ReportingSelection = { ...sevenDaySelection, comparison: "none" };
			yield* page.waitForURL((url) =>
				hasAnalyticsLocation(url, unComparedSelection, { section: activitySection }),
			);
			yield* frame.getByRole("heading", { exact: true, name: "activity-initial" }).waitFor();
			yield* expectReportingSelection(frame, unComparedSelection);
			yield* frame.getByRole("radio", { exact: true, name: "Fixture failure" }).click();
			yield* page.waitForURL((url) =>
				hasAnalyticsLocation(url, unComparedSelection, { section: failureSection }),
			);
			yield* frame.getByText("Couldn't load this section.", { exact: true }).waitFor();
			expect(yield* frame.locator("html").getAttribute("data-mounted-activity-initial")).toBeNull();
			expect(
				yield* frame.getByRole("heading", { exact: true, name: "activity-initial" }).count,
			).toBe(0);
			yield* frame.getByRole("combobox", { exact: true, name: "Group by: Auto" }).click();
			yield* frame.getByRole("option", { exact: true, name: "Year" }).click();
			const yearSelection: ReportingSelection = { ...unComparedSelection, grouping: "year" };
			yield* page.waitForURL((url) =>
				hasAnalyticsLocation(url, yearSelection, { section: failureSection }),
			);
			yield* frame.getByRole("combobox", { exact: true, name: "Group by: Year" }).waitFor();
			yield* frame.getByText("Couldn't load this section.", { exact: true }).waitFor();
			yield* frame.getByRole("button", { exact: true, name: "Try again" }).click();
			yield* frame.getByRole("heading", { exact: true, name: "failure" }).waitFor();
			yield* expectReportingSelection(frame, yearSelection);
			expect(yield* frame.getByTestId("analytics-owner").textContent()).toBe(installed.pluginId);
			yield* frame.getByRole("radio", { exact: true, name: "Fixture activity" }).click();
			yield* page.waitForURL((url) =>
				hasAnalyticsLocation(url, yearSelection, { section: activitySection }),
			);
			yield* frame.getByRole("heading", { exact: true, name: "activity-initial" }).waitFor();
			expect(yield* frame.getByRole("heading", { exact: true, name: "failure" }).count).toBe(0);
			yield* expectReportingSelection(frame, yearSelection);
			yield* page.goBack();
			yield* page.waitForURL((url) =>
				hasAnalyticsLocation(url, yearSelection, { section: failureSection }),
			);
			yield* frame.getByRole("heading", { exact: true, name: "failure" }).waitFor();
			yield* expectReportingSelection(frame, yearSelection);
			yield* page.goBack();
			yield* page.waitForURL((url) =>
				hasAnalyticsLocation(url, unComparedSelection, { section: failureSection }),
			);
			yield* frame.getByRole("combobox", { exact: true, name: "Group by: Auto" }).waitFor();
			yield* frame.getByText("Couldn't load this section.", { exact: true }).waitFor();
			yield* updatePluginState(client, installed.installationId, { isHidden: true });
			const reload = page.getByRole("button", { exact: true, name: "Reload updated page" });
			yield* reload.waitFor();
			yield* reload.click();
			yield* expectEmptyAnalytics(page);
			expect(
				yield* activePluginIframe(page)
					.contentFrame()
					.getByRole("radio", { exact: true, name: "Fixture activity" }).count,
			).toBe(0);
		}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("opens Analytics by touch in the drawer and restores its reporting URL with Back", () =>
	Effect.gen(function* () {
		const { email, password } = yield* createAccountWithoutContributors();
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ hasTouch: true, viewport: { width: 390, height: 844 } });
		yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/v/k/analytics" });
		yield* page.waitForURL(`${getFrontendUrl()}/v/k/analytics`);
		yield* expectEmptyAnalytics(page);

		const drawer = page.getByRole("dialog", { name: "Navigation" });
		yield* activePluginIframe(page)
			.contentFrame()
			.getByRole("button", { name: "Open navigation" })
			.tap();
		yield* drawer.waitFor({ state: "visible" });
		const analytics = drawer.getByRole("link", { exact: true, name: "Analytics" });
		expect(yield* analytics.isVisible()).toBe(true);
		expect(yield* analytics.getAttribute("href")).toBe("/v/k/analytics");
		yield* drawer.getByRole("link", { exact: true, name: "History" }).tap();
		yield* page.getByRole("button", { exact: true, name: "Calendar" }).tap();
		yield* drawer.waitFor({ state: "hidden" });
		yield* page.waitForURL(`${getFrontendUrl()}/v/k/calendar`);
		yield* activePluginIframe(page)
			.contentFrame()
			.getByRole("heading", { level: 1, exact: true, name: "Calendar" })
			.waitFor({ state: "visible" });
		yield* page.goBack();
		yield* page.getByRole("button", { name: "Open navigation" }).tap();
		yield* drawer.waitFor({ state: "visible" });
		yield* drawer.getByText("More pages", { exact: true }).tap();
		yield* analytics.tap();
		yield* drawer.waitFor({ state: "hidden" });
		yield* page.waitForURL(`${getFrontendUrl()}/v/k/analytics`);
		yield* expectEmptyAnalytics(page);

		const reportingSelection: ReportingSelection = {
			grouping: "week",
			comparison: "previous-period",
			range: { kind: "custom", endDate: "2026-09-30", startDate: "2026-09-01" },
		};
		const reportSearch = analyticsSearch(reportingSelection, { keep: "1" });
		const reportPath = `/v/k/analytics?${reportSearch}`;
		yield* page.goto(`${getFrontendUrl()}${reportPath}`);
		yield* page.waitForURL((url) => hasAnalyticsLocation(url, reportingSelection, { keep: "1" }));
		yield* expectEmptyAnalytics(page);
		const frame = activePluginIframe(page).contentFrame();
		const controls = frame.getByRole("region", { exact: true, name: "Analytics controls" });
		yield* controls.getByRole("combobox", { exact: true, name: "Range: Custom dates" }).waitFor();
		yield* controls
			.getByRole("combobox", { exact: true, name: "Compare: Previous period" })
			.waitFor();
		const grouping = controls.getByRole("combobox", { exact: true, name: "Group by: Week" });
		yield* grouping.waitFor({ state: "visible" });
		expect(yield* controls.getByLabel("Start date", { exact: true }).inputValue()).toBe(
			"2026-09-01",
		);
		expect(yield* controls.getByLabel("End date", { exact: true }).inputValue()).toBe("2026-09-30");

		yield* grouping.tap();
		yield* frame.getByRole("option", { exact: true, name: "Month" }).tap();
		const monthSelection: ReportingSelection = { ...reportingSelection, grouping: "month" };
		yield* page.waitForURL((url) => hasAnalyticsLocation(url, monthSelection, { keep: "1" }));
		yield* expectEmptyAnalytics(page);
		yield* controls.getByRole("combobox", { exact: true, name: "Group by: Month" }).waitFor();

		yield* page.goBack();
		yield* page.waitForURL((url) => hasAnalyticsLocation(url, reportingSelection, { keep: "1" }));
		yield* expectEmptyAnalytics(page);
		yield* grouping.waitFor({ state: "visible" });
		yield* controls.getByRole("combobox", { exact: true, name: "Range: Custom dates" }).waitFor();
		yield* controls
			.getByRole("combobox", { exact: true, name: "Compare: Previous period" })
			.waitFor();
		expect(yield* controls.getByLabel("Start date", { exact: true }).inputValue()).toBe(
			"2026-09-01",
		);
		expect(yield* controls.getByLabel("End date", { exact: true }).inputValue()).toBe("2026-09-30");

		yield* page.reload();
		yield* page.waitForURL((url) => hasAnalyticsLocation(url, reportingSelection, { keep: "1" }));
		yield* expectEmptyAnalytics(page);
		yield* grouping.waitFor({ state: "visible" });
		yield* controls.getByRole("combobox", { exact: true, name: "Range: Custom dates" }).waitFor();
		yield* controls
			.getByRole("combobox", { exact: true, name: "Compare: Previous period" })
			.waitFor();
		expect(yield* controls.getByLabel("Start date", { exact: true }).inputValue()).toBe(
			"2026-09-01",
		);
		expect(yield* controls.getByLabel("End date", { exact: true }).inputValue()).toBe("2026-09-30");
	}).pipe(PlaywrightSpawner.withBrowser),
);
