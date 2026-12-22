import { fileURLToPath } from "node:url";

import { OAUTH_BROWSER_EXTENSION_REDIRECT_URIS } from "@ryot-io/contract/oauth";
import { startFakeHttpServerScoped } from "@ryot-io/testing/fake-http-server";
import { Effect, Fiber, Option, Schedule, Stream } from "effect";
import { chromium, Playwright } from "effect-playwright";

import { ContextTracing } from "./e2e-runtime";
import { getSharedHarnessTarget, type HarnessTarget } from "./harness-target";

const unpackedExtension = fileURLToPath(
	new URL("../../../apps/browser-extension/dist/chrome-mv3-e2e", import.meta.url),
);
const [extensionId] = new URL(OAUTH_BROWSER_EXTENSION_REDIRECT_URIS[0]).hostname.split(".", 1);
const extensionPage = (name: "popup" | "setup") => `chrome-extension://${extensionId}/${name}.html`;

/** A browser with the extension installed. Extensions need a profile and the full Chromium. */
const launchBrowserWithExtension = Effect.gen(function* () {
	const playwright = yield* Playwright.Playwright;
	const { record } = yield* ContextTracing;
	const context = yield* playwright.launchPersistentContextScoped(chromium, "", {
		headless: true,
		channel: "chromium",
		viewport: { width: 1280, height: 800 },
		args: [
			`--load-extension=${unpackedExtension}`,
			`--disable-extensions-except=${unpackedExtension}`,
			"--autoplay-policy=no-user-gesture-required",
		],
	});
	yield* record?.(context) ?? Effect.void;
	return context;
});

type Account = { readonly email: string; readonly password: string };

/** Signs the extension in from its setup page, through the window the browser opens for it. */
export const connectExtension = Effect.fnUntraced(function* (
	browser: Playwright.BrowserContext,
	setup: Playwright.Page,
	account: null | Account,
) {
	const opened = yield* browser
		.eventStream("page")
		.pipe(Stream.runHead, Effect.forkChild({ startImmediately: true }));
	yield* setup.getByRole("button", { exact: true, name: "Connect" }).click();
	const signIn = Option.getOrThrow(yield* Fiber.join(opened));
	if (account) {
		yield* signIn.getByLabel("Email address").fill(account.email);
		yield* signIn.getByLabel("Password").fill(account.password);
		yield* signIn.getByRole("button", { exact: true, name: "Sign in" }).last().click();
	}
	yield* signIn.getByRole("button", { name: "Approve" }).click();
	yield* setup.getByRole("button", { name: "Sign out" }).waitFor();
});

/** Opens a browser whose extension is signed in to the target, on the extension's setup page. */
export const openConnectedExtension = Effect.fnUntraced(function* (
	account: Account,
	target: HarnessTarget = getSharedHarnessTarget(),
) {
	const browser = yield* launchBrowserWithExtension;
	const setup = yield* browser.newPage;
	// The browser opens before it has loaded the extension.
	yield* setup
		.goto(extensionPage("setup"))
		.pipe(Effect.retry({ times: 50, schedule: Schedule.spaced("200 millis") }));
	yield* setup.getByLabel("Server address").fill(target.frontendUrl);
	yield* connectExtension(browser, setup, account);
	return { setup, browser };
});

const integrationCard = (setup: Playwright.Page, name: string) =>
	setup.getByRole("heading", { name, exact: true }).locator("xpath=../..");

export const allowIntegration = Effect.fnUntraced(function* (setup: Playwright.Page, name: string) {
	const card = integrationCard(setup, name);
	yield* card.getByRole("button", { exact: true, name: "Allow" }).click();
	yield* card.getByRole("button", { exact: true, name: "Stop allowing" }).waitFor();
});

export const stopAllowingIntegration = Effect.fnUntraced(function* (
	setup: Playwright.Page,
	name: string,
) {
	const card = integrationCard(setup, name);
	yield* card.getByRole("button", { exact: true, name: "Stop allowing" }).click();
	yield* card.getByRole("button", { exact: true, name: "Allow" }).waitFor();
});

/**
 * The popup as it opens on a page. Playwright cannot reach a toolbar popup, so it opens in a tab
 * that is told which page it belongs to.
 */
export const openPopup = Effect.fnUntraced(function* (
	browser: Playwright.BrowserContext,
	page: Playwright.Page,
) {
	const popup = yield* browser.newPage;
	yield* popup.addInitScript({
		content: `{
			const query = chrome.tabs.query.bind(chrome.tabs);
			chrome.tabs.query = async () =>
				(await query({})).filter(({ url }) => url === "${page.url()}");
		}`,
	});
	yield* popup.goto(extensionPage("popup"));
	return popup;
});

/** One integration's row in the popup, with its status and action. */
export const popupRow = (popup: Playwright.Page, name: string) =>
	popup.getByText(name, { exact: true }).locator("xpath=ancestor::*[.//button][1]");

/** Makes the extension renew its access before its next request, as it does every few minutes. */
export const expireExtensionAccess = (setup: Playwright.Page) =>
	setup.use((page) =>
		page.evaluate(`chrome.storage.local.get("connection").then(({ connection }) =>
			chrome.storage.local.set({
				connection: { ...connection, tokens: { ...connection.tokens, expiresAt: 0 } },
			}))`),
	);

export const VIDEO_SECONDS = 3600;

/** An hour of silence, generated in the page. The title and the published title are the query's. */
const videoPage = (title: string) => `<!doctype html>
<title>${title}</title>
<h1>${title}</h1>
<script type="application/ld+json">${JSON.stringify({ name: title, "@type": "Movie" })}</script>
<video muted controls></video>
<script>
	const rate = 3000;
	const samples = rate * ${VIDEO_SECONDS};
	const bytes = new Uint8Array(44 + samples).fill(128);
	const view = new DataView(bytes.buffer);
	const text = (at, value) => [...value].forEach((c, i) => (bytes[at + i] = c.charCodeAt(0)));
	text(0, "RIFF");
	view.setUint32(4, 36 + samples, true);
	text(8, "WAVEfmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, rate, true);
	view.setUint32(28, rate, true);
	view.setUint16(32, 1, true);
	view.setUint16(34, 8, true);
	text(36, "data");
	view.setUint32(40, samples, true);
	document.querySelector("video").src = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
</script>`;

/** Websites with a video on every page. Any name is a site of its own under `localhost`. */
export const startVideoWebsites = startFakeHttpServerScoped(
	(url) =>
		new Response(videoPage(url.searchParams.get("title") ?? "Untitled"), {
			headers: { "Content-Type": "text/html" },
		}),
).pipe(
	Effect.map(
		({ url }) =>
			(site: string, path: string) =>
				`http://${site}.localhost:${new URL(url).port}${path}`,
	),
);

export const playVideo = (page: Playwright.Page, positionSeconds = 0) =>
	page.locator("video").evaluate((video: HTMLVideoElement, position) => {
		video.currentTime = position;
		return video.play();
	}, positionSeconds);

export const pauseVideo = (page: Playwright.Page) =>
	page.locator("video").evaluate((video: HTMLVideoElement) => video.pause());
