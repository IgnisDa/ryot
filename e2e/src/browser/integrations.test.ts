import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createTestUser } from "~/fixtures/kernel";
import { signInThroughHostedOAuth } from "~/support/browser";
import { beforeAll, expect, it, runPromise } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";

const SUITE_ID = crypto.randomUUID();

const PROVIDER_NAME = "Kodi";
const INTEGRATION_NAME = `Kodi ${SUITE_ID}`;
const RENAMED_INTEGRATION = `${INTEGRATION_NAME} renamed`;

let email: string;
let password: string;

const settingsSidebar = (page: Playwright.Page) => page.getByTestId("settings-sidebar");

const wizard = (page: Playwright.Page) => page.getByRole("dialog", { name: "Connect a service" });

const integrationRow = (page: Playwright.Page, name: string) =>
	page.getByRole("link", { name: `Open the ${name} integration` });

const openIntegrations = (page: Playwright.Page) =>
	Effect.gen(function* () {
		yield* page.goto(`${getFrontendUrl()}/settings/preferences`);
		yield* settingsSidebar(page).waitFor({ state: "visible" });
		yield* settingsSidebar(page).getByRole("link", { name: "Integrations" }).click();
		yield* page.waitForURL((url) => url.pathname === "/settings/integrations");
		yield* page.getByRole("heading", { level: 1, name: "Integrations" }).waitFor();
	});

const connectKodi = (page: Playwright.Page) =>
	Effect.gen(function* () {
		yield* page.getByRole("button", { name: "Connect a service" }).first().click();
		yield* wizard(page).waitFor({ state: "visible" });
		yield* page.waitForURL((url) => url.searchParams.get("create") === "true");

		yield* wizard(page).getByLabel("Search services").fill(PROVIDER_NAME);
		yield* wizard(page)
			.getByRole("button", { name: `Connect ${PROVIDER_NAME}` })
			.click();
		yield* wizard(page).getByRole("heading", { name: PROVIDER_NAME }).waitFor();

		yield* wizard(page).getByLabel("Name", { exact: true }).fill(INTEGRATION_NAME);
		yield* wizard(page).getByRole("button", { name: "Continue" }).click();
		yield* wizard(page).getByRole("button", { exact: true, name: "Connect" }).click();
		yield* wizard(page).waitFor({ state: "hidden" });
	});

const withIntegrationsBrowser = <E, R>(run: (page: Playwright.Page) => Effect.Effect<void, E, R>) =>
	Effect.gen(function* () {
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 800 } });
		yield* signInThroughHostedOAuth(page, email, password);
		yield* run(page);
	});

beforeAll(() =>
	runPromise(
		Effect.gen(function* () {
			const user = yield* createTestUser();
			email = user.email;
			password = user.password;
		}),
	),
);

it.live("connects, edits and deletes an integration from settings", () =>
	withIntegrationsBrowser((page) =>
		Effect.gen(function* () {
			yield* openIntegrations(page);
			yield* page.getByText("No integrations yet").waitFor({ state: "visible" });

			yield* connectKodi(page);
			yield* page.waitForURL((url) => url.pathname.startsWith("/settings/integrations/"));
			yield* openIntegrations(page);
			const row = integrationRow(page, INTEGRATION_NAME);
			yield* row.waitFor({ state: "visible" });
			expect(yield* row.innerText()).toContain("Webhook");
			expect(yield* row.innerText()).toContain("Nothing received yet");

			yield* page.getByRole("button", { name: "Sync all integrations" }).click();
			yield* page
				.getByText("Sync started. Updates will appear as integrations finish.")
				.waitFor({ state: "visible" });

			yield* row.click();
			yield* page.waitForURL((url) => url.pathname.startsWith("/settings/integrations/"));
			yield* page.getByRole("heading", { level: 1, name: INTEGRATION_NAME }).waitFor();
			yield* page.getByRole("textbox", { name: "Webhook URL" }).waitFor({ state: "visible" });
			yield* page.getByText("This integration hasn't run yet.").waitFor({ state: "visible" });

			yield* page.getByLabel("Name", { exact: true }).fill(RENAMED_INTEGRATION);
			yield* page.getByRole("button", { name: "Save changes" }).click();
			yield* page.getByRole("heading", { level: 1, name: RENAMED_INTEGRATION }).waitFor();

			yield* page.getByRole("button", { name: "Integration actions" }).click();
			yield* page.getByRole("menuitem", { name: "Delete integration" }).click();
			const confirmation = page.getByRole("alertdialog", { name: "Delete this integration?" });
			yield* confirmation.waitFor({ state: "visible" });
			yield* confirmation.getByRole("button", { name: "Delete integration" }).click();

			yield* page.waitForURL((url) => url.pathname === "/settings/integrations");
			yield* page.getByText("No integrations yet").waitFor({ state: "visible" });
			expect(yield* integrationRow(page, RENAMED_INTEGRATION).count).toBe(0);
		}),
	).pipe(PlaywrightSpawner.withBrowser),
);

it.live("keeps the wizard in the URL so closing it returns to the list", () =>
	withIntegrationsBrowser((page) =>
		Effect.gen(function* () {
			yield* openIntegrations(page);
			yield* page.getByRole("button", { name: "Connect a service" }).first().click();
			yield* wizard(page).waitFor({ state: "visible" });

			yield* wizard(page).getByLabel("Search services").fill(`nomatch${SUITE_ID}`);
			yield* wizard(page).getByText("No matches", { exact: true }).waitFor({ state: "visible" });

			yield* wizard(page).getByRole("button", { name: "Close the integration wizard" }).click();
			yield* wizard(page).waitFor({ state: "hidden" });
			yield* page.waitForURL((url) => !url.searchParams.has("create"));
		}),
	).pipe(PlaywrightSpawner.withBrowser),
);

it.live("pauses integrations for the account and keeps the choice after a reload", () =>
	withIntegrationsBrowser((page) =>
		Effect.gen(function* () {
			yield* openIntegrations(page);
			const pause = page.getByRole("switch", { name: "Pause integrations" });
			yield* pause.waitFor({ state: "visible" });
			expect(yield* pause.getAttribute("aria-checked")).toBe("false");

			yield* pause.click();
			yield* page
				.getByRole("switch", { checked: true, disabled: false, name: "Pause integrations" })
				.waitFor({ state: "visible" });

			yield* page.reload();
			yield* pause.waitFor({ state: "visible" });
			expect(yield* pause.getAttribute("aria-checked")).toBe("true");

			yield* pause.click();
			yield* page
				.getByRole("switch", { checked: false, disabled: false, name: "Pause integrations" })
				.waitFor({ state: "visible" });
		}),
	).pipe(PlaywrightSpawner.withBrowser),
);
