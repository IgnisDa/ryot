import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient, createEventFixture } from "~/fixtures/kernel";
import { createBuiltinMediaLifecycleFixture } from "~/fixtures/plugins/media";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";
import { runFileOnIsolatedServer } from "~/support/isolated-harness";

runFileOnIsolatedServer("Usage consent", {
	UMAMI_HOST_URL: "https://analytics.invalid",
	UMAMI_WEBSITE_ID: "00000000-0000-4000-8000-000000000001",
});
it.live("asks once someone has logged something, and remembers what this account chose", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage();
		yield* signInThroughHostedOAuth(page, email, password);
		const card = page.getByText("Help improve Ryot?", { exact: true });
		yield* page.getByRole("heading", { name: "Get started" }).waitFor();
		expect(yield* card.count).toBe(0);

		const movie = yield* createBuiltinMediaLifecycleFixture(client, { entitySchemaSlug: "movie" });
		yield* createEventFixture(client, {
			properties: {},
			entityId: movie.entityId,
			eventSchemaSlug: movie.backlogEventSchemaSlug,
		});
		yield* page.reload();
		yield* card.waitFor();
		const prompt = page.getByRole("dialog", { name: "Share usage statistics?" });
		expect(yield* prompt.count).toBe(0);
		yield* page.getByRole("button", { name: "See what's shared" }).click();
		yield* prompt.getByText(/analytics\.invalid/).waitFor();
		yield* prompt.getByText("Country (optional)", { exact: true }).waitFor();
		yield* prompt.getByRole("button", { name: "Close" }).click();
		yield* card.waitFor({ state: "hidden" });

		yield* page.goto(`${getFrontendUrl()}/settings/account`);
		yield* page.getByRole("link", { name: "Privacy policy" }).waitFor();
		const privacy = page
			.getByRole("heading", { exact: true, name: "Privacy" })
			.locator("xpath=ancestor::section[1]");
		const manage = privacy.getByRole("button", { name: "Manage" });
		yield* privacy.getByText("Off", { exact: true }).waitFor();
		expect(yield* prompt.count).toBe(0);
		yield* manage.click();
		yield* prompt.getByRole("button", { name: "Share statistics" }).click();
		yield* privacy.getByText("On", { exact: true }).waitFor();
		yield* page.reload();
		yield* manage.click();
		yield* page
			.getByRole("dialog", { name: "Usage statistics" })
			.getByRole("button", { name: "Stop sharing" })
			.click();
		yield* privacy.getByText("Off", { exact: true }).waitFor();
		yield* page.reload();
		yield* privacy.getByText("Off", { exact: true }).waitFor();
		expect(yield* prompt.count).toBe(0);
	}).pipe(PlaywrightSpawner.withBrowser),
);
