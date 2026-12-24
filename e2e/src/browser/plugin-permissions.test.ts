import { pluginPath } from "@ryot-io/contract/modules/plugins/navigation";
import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient, installFixtureClientPlugin } from "~/fixtures/kernel";
import { compactViewport, desktopViewport, signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";

it.live("holds plugin code until consent and requires consent again after revocation", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const installed = yield* installFixtureClientPlugin(client);
		const path = pluginPath(installed.packageId);
		const page = yield* (yield* Playwright.Browser).newPage({ viewport: compactViewport });
		yield* signInThroughHostedOAuth(page, email, password, {
			entryPath: path,
			manualPermissions: true,
		});
		const allow = page.getByRole("button", { exact: true, name: "Allow" });
		yield* allow.waitFor();
		expect(yield* page.locator("iframe").count).toBe(0);
		for (const viewport of [desktopViewport, compactViewport]) {
			yield* page.setViewportSize(viewport);
			expect(
				yield* allow.evaluate(
					(button) => button.getBoundingClientRect().right <= window.innerWidth,
				),
			).toBe(true);
		}
		yield* page.getByRole("button", { exact: true, name: "Not now" }).click();
		yield* page.waitForURL((url) => url.pathname === "/home");
		yield* page.goto(getFrontendUrl() + path);
		yield* allow.click();
		yield* page.locator("iframe").waitFor();
		yield* page.reload();
		yield* page.locator("iframe").waitFor();
		yield* page.goto(getFrontendUrl() + "/settings/plugin-preferences");
		yield* page.getByRole("link", { exact: true, name: "Fixture" }).click();
		const access = page.getByRole("switch", { exact: true, name: "Data access" });
		yield* access.waitFor();
		expect(yield* access.getAttribute("aria-checked")).toBe("true");
		yield* access.click();
		yield* page
			.getByRole("switch", { exact: true, checked: false, disabled: false, name: "Data access" })
			.waitFor();
		yield* page.goto(getFrontendUrl() + path);
		yield* allow.waitFor();
		expect(yield* page.locator("iframe").count).toBe(0);
	}).pipe(PlaywrightSpawner.withBrowser),
);
