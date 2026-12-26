import { BROWSER_SESSION_PATH } from "@ryot-io/contract/oauth";
import { Effect, Fiber, Option, Stream } from "effect";
import type { Playwright } from "effect-playwright";

import { getFrontendUrl } from "~/support/harness-target";

type BrowserSignInOptions = {
	readonly entryPath?: string;
	readonly frontendUrl?: string;
	readonly captureHistory?: boolean;
	readonly manualPermissions?: boolean;
};

export const watchBrowserSessionExchange = (page: Playwright.Page) =>
	page.eventStream("response").pipe(
		Stream.filter(
			(response) =>
				response.request().method() === "POST" &&
				new URL(response.url()).pathname === BROWSER_SESSION_PATH,
		),
		Stream.runHead,
		Effect.map(Option.getOrThrow),
		Effect.forkChild({ startImmediately: true }),
	);

export const signInThroughHostedOAuth = (
	page: Playwright.Page,
	email: string,
	password: string,
	options: BrowserSignInOptions = {},
) =>
	Effect.gen(function* () {
		if (!options.manualPermissions) {
			yield* page.addInitScript(() => {
				if (window !== window.top) {
					return;
				}
				new MutationObserver(() => {
					for (const button of document.querySelectorAll<HTMLButtonElement>(
						'[data-testid="review-plugin-data"]:enabled, [data-testid="allow-plugin-data"]:enabled, [data-testid="deny-plugin-device"]:enabled',
					)) {
						button.click();
					}
				}).observe(document, {
					subtree: true,
					childList: true,
					attributes: true,
					attributeFilter: ["disabled"],
				});
			});
		}
		const frontendUrl = options.frontendUrl ?? getFrontendUrl();
		yield* page.goto(`${frontendUrl}${options.entryPath ?? "/auth"}`);
		yield* page.waitForURL((url) => url.pathname === "/oauth/login");
		yield* page.getByLabel("Email address").fill(email);
		yield* page.getByLabel("Password").fill(password);
		const historyLengthBeforeSubmit = options.captureHistory
			? yield* page.evaluate(() => history.length)
			: undefined;
		yield* page.getByRole("button", { exact: true, name: "Sign in" }).last().click();
		yield* page.getByTestId("authenticated-shell").waitFor({ state: "visible" });
		return { homeUrl: page.url(), historyLengthBeforeSubmit };
	});

export const waitForSearchParam = (page: Playwright.Page, value: null | string) =>
	page
		.locator("body")
		.waitForFunction(
			(body, expected) =>
				new URLSearchParams(body.ownerDocument.location.search).get("search") === expected,
			value,
		);

export const pluginFrame = (page: Playwright.Page) => page.locator("iframe:visible").contentFrame();

export const chooseMenuItem = (container: Playwright.FrameLocator, trigger: string, item: string) =>
	Effect.gen(function* () {
		yield* container.getByRole("button", { exact: true, name: trigger }).click();
		yield* container.getByRole("menuitem", { name: item, exact: true }).click();
	});

export const activePluginIframe = (page: Playwright.Page) =>
	page.locator('main > div:not([aria-hidden="true"]) iframe');

export const termDefinition = (container: Playwright.Locator, term: string, index = 0) =>
	container
		.getByRole("term")
		.and(container.getByText(term, { exact: true }))
		.locator("xpath=..")
		.getByRole("definition")
		.nth(index);

export const desktopViewport = { width: 1280, height: 900 };
export const compactViewport = { width: 390, height: 844 };
export const colorSchemes: ReadonlyArray<"dark" | "light"> = ["light", "dark"];
export const chartVisualCases = [
	{ name: "desktop", chartHeight: 260, viewport: desktopViewport },
	{ name: "compact", chartHeight: 200, viewport: compactViewport },
];

export const chooseFile = (
	page: Playwright.Page,
	trigger: Playwright.Locator,
	file: { readonly name: string; readonly buffer: Buffer; readonly mimeType: string },
) =>
	Effect.gen(function* () {
		const chooser = yield* page
			.eventStream("filechooser")
			.pipe(Stream.runHead, Effect.forkChild({ startImmediately: true }));
		yield* trigger.click();
		const picked = Option.getOrThrow(yield* Fiber.join(chooser));
		yield* picked.setFiles(file);
	});

/** Opens a plugin's own preferences from its entry in Settings → Plugins. */
export const openPluginPreferences = Effect.fn(function* (
	page: Playwright.Page,
	name: string,
	frontendUrl = getFrontendUrl(),
) {
	yield* page.goto(`${frontendUrl}/settings/plugins`);
	const plugin = page.locator(`details:has(summary :text-is("${name}"))`).first();
	yield* plugin.locator("summary").first().click();
	yield* plugin.getByRole("link", { exact: true, name: "Preferences" }).click();
	yield* page.waitForURL((url) => /^\/settings\/plugin-preferences\/[^/]+$/.test(url.pathname));
});
