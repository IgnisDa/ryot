import { Effect, Option } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import {
	installPreferencePrivatePlugin,
	listPluginUserSettings,
} from "~/fixtures/kernel/plugin-user-settings";
import { findMediaPluginUserSettings } from "~/fixtures/plugins/media";
import { requirePresent } from "~/support/assertions";
import { compactViewport, signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getSharedHarnessTarget } from "~/support/harness-target";

const settingsSidebar = (page: Playwright.Page) => page.getByTestId("settings-sidebar");

const openPluginPreferences = (page: Playwright.Page, frontendUrl: string) =>
	Effect.gen(function* () {
		yield* page.goto(`${frontendUrl}/settings/preferences`);
		yield* settingsSidebar(page).waitFor({ state: "visible" });
		yield* settingsSidebar(page).getByRole("link", { name: "Plugin preferences" }).click();
		yield* page.waitForURL((url) => url.pathname === "/settings/plugin-preferences");
		yield* page.getByRole("heading", { level: 1, name: "Plugin preferences" }).waitFor();
	});

it.live("saves plugin preferences, validates drafts, and guards unsaved navigation", () =>
	Effect.gen(function* () {
		const target = getSharedHarnessTarget();
		const owner = yield* createAuthenticatedClient(target);
		const privatePlugin = yield* installPreferencePrivatePlugin({ client: owner.client });
		const outsider = yield* createAuthenticatedClient(target);
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 800 } });
		yield* signInThroughHostedOAuth(page, owner.email, owner.password, {
			frontendUrl: target.frontendUrl,
		});

		yield* page.goto(`${target.frontendUrl}/settings/preferences`);
		yield* page.getByRole("combobox", { name: "Content language: Default" }).waitFor();
		expect(yield* page.getByRole("switch", { name: "Show adult titles" }).count).toBe(0);
		yield* page.getByRole("combobox", { name: "Content language: Default" }).click();
		yield* page.getByRole("option", { exact: true, name: "Spanish" }).click();
		yield* page.getByRole("button", { name: "Save changes" }).click();
		yield* page.getByText("Preferences saved.").waitFor({ state: "visible" });
		yield* page.reload();
		yield* page.getByRole("combobox", { name: "Content language: Spanish" }).waitFor();

		yield* openPluginPreferences(page, target.frontendUrl);
		const mediaLink = page.getByRole("main").getByRole("link", { name: "Media" });
		yield* mediaLink.click();
		yield* page.waitForURL((url) => /\/settings\/plugin-preferences\/[^/]+$/.test(url.pathname));
		const adultTitles = page.getByRole("switch", { name: "Show adult titles" });
		yield* adultTitles.waitFor({ state: "visible" });
		expect(yield* adultTitles.getAttribute("aria-checked")).toBe("false");
		yield* page.getByText("Movie sources", { exact: true }).waitFor({ state: "visible" });
		yield* adultTitles.click();
		yield* page
			.getByRole("combobox", { exact: true, name: "Viewing country: Automatic (browser region)" })
			.click();
		yield* page.getByRole("combobox", { name: "Search Viewing country" }).fill("India");
		yield* page.getByRole("option", { exact: true, name: "India" }).click();
		yield* page.getByRole("button", { name: "Save changes" }).click();
		yield* page.getByText("Plugin settings saved.").waitFor({ state: "visible" });
		yield* page.reload();
		expect(yield* adultTitles.getAttribute("aria-checked")).toBe("true");
		yield* page.getByRole("combobox", { exact: true, name: "Viewing country: India" }).waitFor();
		const mediaSetting = yield* findMediaPluginUserSettings(owner.client);
		expect(mediaSetting.settings).toMatchObject({
			allowNsfw: true,
			viewingRegion: "IN",
			consumedOnVisualNovel: ["PC", "Nintendo Switch"],
		});

		yield* page.getByRole("button", { name: "Reset to defaults" }).click();
		yield* page.getByText("Plugin settings reset to defaults.").waitFor({ state: "visible" });
		yield* page.reload();
		expect(yield* adultTitles.getAttribute("aria-checked")).toBe("false");
		yield* page
			.getByRole("combobox", { exact: true, name: "Viewing country: Automatic (browser region)" })
			.waitFor();
		expect((yield* findMediaPluginUserSettings(owner.client)).settings).toEqual({});

		yield* openPluginPreferences(page, target.frontendUrl);
		yield* page.getByRole("main").getByRole("link", { name: "Preference test plugin" }).click();
		yield* page.waitForURL((url) => /\/settings\/plugin-preferences\/[^/]+$/.test(url.pathname));
		const enabled = page.getByRole("switch", { name: "Enable reminders" });
		const limit = page.getByRole("textbox", { name: "Reminder limit" });
		expect(yield* enabled.getAttribute("aria-checked")).toBe("false");
		expect(yield* limit.inputValue()).toBe("5");
		yield* enabled.click();
		yield* limit.fill("3");
		yield* page.getByRole("button", { name: "Save changes" }).click();
		yield* page.getByText("Plugin settings saved.").waitFor({ state: "visible" });
		yield* page.reload();
		expect(yield* enabled.getAttribute("aria-checked")).toBe("true");
		expect(yield* limit.inputValue()).toBe("3");

		yield* limit.fill("11");
		yield* page.getByRole("button", { name: "Save changes" }).click();
		yield* page.locator('[data-invalid="true"]').getByRole("alert").waitFor({ state: "visible" });
		expect(yield* page.getByText("Plugin settings saved.").count).toBe(0);

		yield* settingsSidebar(page).getByRole("link", { name: "Account" }).click();
		const confirmation = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
		yield* confirmation.waitFor({ state: "visible" });
		yield* confirmation.getByRole("button", { name: "Cancel" }).click();
		yield* confirmation.waitFor({ state: "hidden" });
		expect(yield* limit.inputValue()).toBe("11");

		yield* settingsSidebar(page).getByRole("link", { name: "Account" }).click();
		yield* confirmation.waitFor({ state: "visible" });
		yield* confirmation.getByRole("button", { name: "Discard changes" }).click();
		yield* page.waitForURL((url) => url.pathname === "/settings/account");
		yield* page.getByRole("heading", { level: 2, name: "Profile" }).waitFor();
		const persistedPrivate = requirePresent(
			(yield* listPluginUserSettings(owner.client)).find(
				({ id }) => id === privatePlugin.setting.id,
			),
			"Private plugin settings not found",
		);
		expect(persistedPrivate.settings).toEqual({ limit: 3, enabled: true });

		const outsiderPage = yield* browser.newPage({ viewport: { width: 1280, height: 800 } });
		yield* signInThroughHostedOAuth(outsiderPage, outsider.email, outsider.password, {
			frontendUrl: target.frontendUrl,
		});
		yield* outsiderPage.goto(
			`${target.frontendUrl}/settings/plugin-preferences/${privatePlugin.setting.id}`,
		);
		yield* outsiderPage.getByText("Plugin preferences not found.").waitFor({ state: "visible" });
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("fits a choice's track to its options on a phone", () =>
	Effect.gen(function* () {
		const target = getSharedHarnessTarget();
		const owner = yield* createAuthenticatedClient(target);
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: compactViewport });
		yield* signInThroughHostedOAuth(page, owner.email, owner.password, {
			frontendUrl: target.frontendUrl,
		});

		yield* page.goto(`${target.frontendUrl}/settings/plugin-preferences`);
		yield* page.getByRole("main").getByRole("link", { name: "Fitness" }).click();
		const units = page.getByRole("radiogroup", { name: "Display units" });
		yield* units.waitFor({ state: "visible" });
		const track = Option.getOrThrow(yield* units.boundingBox());
		const last = Option.getOrThrow(yield* units.getByRole("radio").last().boundingBox());
		expect(track.x + track.width - (last.x + last.width)).toBeLessThan(8);
	}).pipe(PlaywrightSpawner.withBrowser),
);
