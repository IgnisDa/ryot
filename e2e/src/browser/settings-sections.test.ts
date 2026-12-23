import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createTestUser } from "~/fixtures/kernel";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";

const settingsSidebar = (page: Playwright.Page) => page.getByTestId("settings-sidebar");

it.live("keeps account and server-wide sections on their own pages", () =>
	Effect.gen(function* () {
		const { email, password } = yield* createTestUser();
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 800 } });
		yield* signInThroughHostedOAuth(page, email, password);

		yield* page.goto(`${getFrontendUrl()}/settings`);
		yield* page.waitForURL((url) => url.pathname === "/settings/preferences");
		yield* page.getByRole("combobox", { name: /^Content language:/ }).waitFor({ state: "visible" });
		yield* settingsSidebar(page).getByRole("link", { name: "Plugin preferences" }).click();
		yield* page.waitForURL((url) => url.pathname === "/settings/plugin-preferences");
		yield* page.getByRole("heading", { level: 1, name: "Plugin preferences" }).waitFor();

		expect(yield* settingsSidebar(page).getByRole("link", { name: "Upgrade report" }).count).toBe(
			0,
		);
		yield* page.goto(`${getFrontendUrl()}/settings/upgrade-report`);
		yield* page.getByText("Nothing from before the upgrade", { exact: true }).waitFor();
		yield* page.reload();
		yield* page.getByText("Nothing from before the upgrade", { exact: true }).waitFor();

		yield* settingsSidebar(page).getByRole("link", { name: "Account" }).click();
		yield* page.waitForURL((url) => url.pathname === "/settings/account");
		yield* page.getByRole("heading", { level: 2, name: "Profile" }).waitFor();
		expect(yield* page.getByRole("heading", { name: "Version" }).count).toBe(0);
		expect(yield* page.getByRole("link", { name: /Manage this server/ }).count).toBe(0);

		expect(yield* settingsSidebar(page).getByRole("link", { name: "About" }).count).toBe(0);
		yield* settingsSidebar(page).getByRole("link", { name: "Server administration" }).click();
		yield* page.waitForURL((url) => url.pathname === "/settings/administration");
		yield* page
			.getByRole("heading", { level: 2, name: "Version" })
			.locator("xpath=ancestor::section[1]")
			.getByText("Server", { exact: true })
			.waitFor({ state: "visible" });
		yield* page.getByRole("link", { name: /Manage this server/ }).click();
		yield* page.waitForURL((url) => url.pathname.startsWith("/instance-admin"));
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("scrolls a short settings sidebar to every section with registered icons", () =>
	Effect.gen(function* () {
		const { email, password } = yield* createTestUser();
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 480 } });
		yield* signInThroughHostedOAuth(page, email, password);

		yield* page.goto(`${getFrontendUrl()}/settings/preferences`);
		const administration = settingsSidebar(page).getByRole("link", {
			name: "Server administration",
		});
		yield* administration.waitFor({ state: "attached" });
		expect(yield* settingsSidebar(page).locator('[data-app-icon="fallback"]').count).toBe(0);
		yield* administration.click();
		yield* page.waitForURL((url) => url.pathname === "/settings/administration");
	}).pipe(PlaywrightSpawner.withBrowser),
);
