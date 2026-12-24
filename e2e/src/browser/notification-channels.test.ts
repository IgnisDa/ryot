import { type FakeHttpServer, startFakeHttpServer } from "@ryot-io/testing/fake-http-server";
import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createTestUser } from "~/fixtures/kernel";
import { signInThroughHostedOAuth } from "~/support/browser";
import { afterAll, beforeAll, expect, it, runPromise } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";

const SUITE_ID = crypto.randomUUID();

let email: string;
let password: string;
let provider: FakeHttpServer;

const settingsSidebar = (page: Playwright.Page) => page.getByTestId("settings-sidebar");

const wizard = (page: Playwright.Page) => page.getByRole("dialog", { name: "Add a channel" });

const openNotificationChannels = (page: Playwright.Page) =>
	Effect.gen(function* () {
		yield* page.goto(`${getFrontendUrl()}/settings/preferences`);
		yield* settingsSidebar(page).waitFor({ state: "visible" });
		yield* settingsSidebar(page).getByRole("link", { name: "Notification channels" }).click();
		yield* page.waitForURL((url) => url.pathname === "/settings/notification-channels");
		yield* page.getByRole("heading", { level: 1, name: "Notification channels" }).waitFor();
	});

const addDiscordChannel = (page: Playwright.Page) =>
	Effect.gen(function* () {
		yield* page.getByRole("button", { name: "Add a channel" }).first().click();
		yield* wizard(page).waitFor({ state: "visible" });
		yield* page.waitForURL((url) => url.searchParams.get("create") === "true");

		yield* wizard(page).getByRole("button", { name: "Add Discord" }).click();
		yield* wizard(page).getByRole("heading", { name: "Discord" }).waitFor();

		yield* wizard(page).getByLabel("Webhook URL").fill(`${provider.url}/webhook/${SUITE_ID}`);
		yield* wizard(page).getByRole("button", { name: "Continue" }).click();
		yield* wizard(page).getByRole("button", { exact: true, name: "Add channel" }).click();
		yield* wizard(page).waitFor({ state: "hidden" });
	});

const withNotificationsBrowser = <E, R>(
	run: (page: Playwright.Page) => Effect.Effect<void, E, R>,
) =>
	Effect.gen(function* () {
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 800 } });
		yield* signInThroughHostedOAuth(page, email, password);
		yield* run(page);
	});

beforeAll(() =>
	runPromise(
		Effect.gen(function* () {
			provider = yield* startFakeHttpServer(() => new Response(null, { status: 204 }));
			const user = yield* createTestUser();
			email = user.email;
			password = user.password;
		}),
	),
);

afterAll(() => provider.stop());

it.live("adds, pauses, tests and deletes a notification channel", () =>
	withNotificationsBrowser((page) =>
		Effect.gen(function* () {
			yield* openNotificationChannels(page);
			yield* page.getByText("No notification channels yet").waitFor({ state: "visible" });

			yield* addDiscordChannel(page);
			const row = page.getByText(`Discord webhook at ${provider.url}`);
			yield* row.waitFor({ state: "visible" });
			expect(yield* row.innerText()).not.toContain("Paused");

			yield* page
				.getByRole("button", { name: "Send a test notification to your channels" })
				.click();
			yield* page.getByText("Test notification sent.").waitFor({ state: "visible" });
			expect(provider.requests).toHaveLength(1);

			const choose = page.getByRole("button", { name: "Choose what the Discord channel sends" });
			const choices = page.getByRole("dialog", { name: "Notifications for Discord" });
			yield* choose.click();
			yield* choices.getByRole("heading", { name: "Fitness" }).waitFor();
			yield* choices.getByRole("switch", { checked: true, name: "Reminders" }).click();
			yield* choices.getByRole("switch", { checked: false, name: "Reminders" }).waitFor();
			yield* choices.getByRole("button", { name: "Close" }).click();
			yield* choices.waitFor({ state: "hidden" });
			yield* page.reload();
			yield* choose.click();
			yield* choices.getByRole("switch", { checked: false, name: "Reminders" }).waitFor();
			expect(yield* choices.getByRole("switch", { checked: false }).count).toBe(1);
			yield* choices.getByRole("button", { name: "Close" }).click();
			yield* choices.waitFor({ state: "hidden" });

			yield* page.getByRole("switch", { exact: true, checked: true, name: "Discord" }).click();
			yield* page
				.getByRole("switch", { exact: true, checked: false, name: "Discord" })
				.waitFor({ state: "visible" });
			expect(yield* row.innerText()).toContain("Paused");

			yield* page.getByRole("button", { name: "Delete the Discord channel" }).click();
			const confirmation = page.getByRole("alertdialog", { name: "Delete the Discord channel?" });
			yield* confirmation.waitFor({ state: "visible" });
			yield* confirmation.getByRole("button", { name: "Delete channel" }).click();

			yield* page.getByText("No notification channels yet").waitFor({ state: "visible" });
		}),
	).pipe(PlaywrightSpawner.withBrowser),
);

it.live("hides email behind the SMTP requirement and keeps the wizard in the URL", () =>
	withNotificationsBrowser((page) =>
		Effect.gen(function* () {
			yield* openNotificationChannels(page);
			yield* page.getByRole("button", { name: "Add a channel" }).first().click();
			yield* wizard(page).waitFor({ state: "visible" });

			yield* wizard(page).getByRole("button", { name: "Email is unavailable" }).waitFor();
			yield* wizard(page)
				.getByText("Email isn't set up on this server.")
				.waitFor({ state: "visible" });

			yield* wizard(page).getByLabel("Search channels").fill(`nomatch${SUITE_ID}`);
			yield* wizard(page).getByText("No matches").waitFor({ state: "visible" });

			yield* wizard(page)
				.getByRole("button", { name: "Close the notification channel wizard" })
				.click();
			yield* wizard(page).waitFor({ state: "hidden" });
			yield* page.waitForURL((url) => !url.searchParams.has("create"));
		}),
	).pipe(PlaywrightSpawner.withBrowser),
);
