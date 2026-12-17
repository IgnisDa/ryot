import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createTestUser } from "~/fixtures/kernel";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";
import { runFileOnIsolatedServer } from "~/support/isolated-harness";

runFileOnIsolatedServer("Usage consent", {
	UMAMI_HOST_URL: "https://analytics.invalid",
	UMAMI_WEBSITE_ID: "00000000-0000-4000-8000-000000000001",
});
it.live("keeps analytics optional and remembers refusal and withdrawal for this account", () =>
	Effect.gen(function* () {
		const { email, password } = yield* createTestUser();
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage();
		yield* signInThroughHostedOAuth(page, email, password);
		const prompt = page.getByRole("dialog", { name: "Share usage statistics?" });
		yield* prompt.getByText(/analytics\.invalid/).waitFor();
		yield* prompt.getByText("Country (optional)", { exact: true }).waitFor();
		yield* prompt.getByRole("button", { name: "No thanks" }).click();
		yield* prompt.waitFor({ state: "hidden" });
		yield* page.goto(`${getFrontendUrl()}/settings/account`);
		yield* page.getByRole("link", { name: "Privacy policy" }).waitFor();
		const allow = page.getByRole("button", { name: "Share statistics" });
		yield* allow.waitFor();
		expect(yield* prompt.count).toBe(0);
		yield* allow.click();
		const withdraw = page.getByRole("button", { name: "Stop sharing" });
		yield* withdraw.waitFor();
		yield* page.reload();
		yield* withdraw.click();
		yield* allow.waitFor();
		yield* page.reload();
		yield* allow.waitFor();
		expect(yield* prompt.count).toBe(0);
	}).pipe(PlaywrightSpawner.withBrowser),
);
