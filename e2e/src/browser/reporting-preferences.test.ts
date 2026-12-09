import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient, getUserSettings } from "~/fixtures/kernel";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";

const reportingTimeZone = (page: Playwright.Page) =>
	page.getByRole("textbox", { name: "Reporting time zone" });

it.live("initializes an existing account from its first signed-in browser", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		expect((yield* getUserSettings(client)).preferences.interfaceLocale).toBeNull();
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ locale: "en-GB" });
		yield* signInThroughHostedOAuth(page, email, password);
		yield* page.goto(`${getFrontendUrl()}/settings/preferences`);
		yield* page.getByRole("combobox", { name: "Interface language: British English" }).waitFor();
		expect((yield* getUserSettings(client)).preferences.interfaceLocale).toBe("en-GB");
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("keeps account locale and reporting zone across devices", () =>
	Effect.gen(function* () {
		const browser = yield* Playwright.Browser;
		const home = getFrontendUrl();
		const email = `reporting-${yield* randomUuid}@example.com`;
		const password = "password123";
		const firstContext = yield* browser.newContext({
			locale: "en-AU",
			timezoneId: "America/New_York",
			viewport: { width: 1280, height: 800 },
		});
		const firstPage = yield* firstContext.newPage;
		yield* firstPage.goto(`${home}/auth`);
		yield* firstPage.waitForURL((url) => url.pathname === "/oauth/login");
		yield* firstPage
			.getByRole("radiogroup", { name: "Authentication mode" })
			.getByRole("radio", { exact: true, name: "Sign up" })
			.click();
		yield* firstPage.getByLabel("Email address").fill(email);
		yield* firstPage.getByLabel("Password").fill(password);
		yield* firstPage.getByRole("button", { exact: true, name: "Create account" }).click();
		yield* firstPage.getByTestId("authenticated-shell").waitFor({ state: "visible" });

		yield* firstPage.goto(`${home}/settings/preferences`);
		const firstZone = reportingTimeZone(firstPage);
		yield* firstZone.waitFor({ state: "visible" });
		expect(yield* firstZone.inputValue()).toBe("America/New_York");
		yield* firstPage
			.getByRole("combobox", { name: "Interface language: Australian English" })
			.waitFor();
		yield* firstPage
			.getByRole("combobox", { name: "First day of the week: Language default (Monday)" })
			.waitFor();
		yield* firstZone.fill("Asia/Kolkata");
		yield* firstPage.getByRole("button", { name: "Save changes" }).click();
		yield* firstPage.getByText("Preferences saved.", { exact: true }).waitFor({ state: "visible" });

		const secondContext = yield* browser.newContext({
			locale: "en-US",
			timezoneId: "Pacific/Auckland",
			viewport: { width: 1280, height: 800 },
		});
		const secondPage = yield* secondContext.newPage;
		yield* signInThroughHostedOAuth(secondPage, email, password);
		yield* secondPage.goto(`${home}/settings/preferences`);
		const secondZone = reportingTimeZone(secondPage);
		yield* secondZone.waitFor({ state: "visible" });
		expect(yield* secondZone.inputValue()).toBe("Asia/Kolkata");

		yield* secondPage
			.getByRole("combobox", { name: "Interface language: Australian English" })
			.click();
		yield* secondPage.getByRole("option", { name: "Use device language" }).click();
		yield* secondPage.getByRole("button", { name: "Save changes" }).click();
		yield* secondPage.getByText("Preferences saved.", { exact: true }).waitFor();
		yield* secondPage
			.getByRole("combobox", { name: "Interface language: American English" })
			.waitFor();
		yield* secondPage
			.getByRole("combobox", { name: "First day of the week: Language default (Sunday)" })
			.waitFor();

		yield* secondZone.fill("Not/AZone");
		yield* secondZone.blur();
		yield* secondPage
			.getByText("Enter a time zone such as America/New_York.", { exact: true })
			.waitFor({ state: "visible" });
		expect(yield* secondPage.getByRole("button", { name: "Save changes" }).isDisabled()).toBe(true);
	}).pipe(PlaywrightSpawner.withBrowser),
);
