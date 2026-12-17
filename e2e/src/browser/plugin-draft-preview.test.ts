import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { startAssistantProvider } from "~/fixtures/kernel/assistant-provider";
import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { signInThroughHostedOAuth } from "~/support/browser";
import { it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";

it.live("previews a plugin draft Ryo built in the conversation and full screen", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		let round = 0;
		const provider = yield* startAssistantProvider(() =>
			Effect.sync(() =>
				round++ === 0
					? {
							name: "plugin_create",
							arguments: { slug: "reading-log", template: "tracker", name: "Reading log" },
						}
					: { text: "Your reading log draft is ready to preview." },
			),
		);
		yield* client.call((api) =>
			api.assistant.configureProvider({
				payload: {
					model: "local",
					imageInput: false,
					api: "openai-compatible",
					baseUrl: `${provider.url}/v1`,
				},
			}),
		);
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 800 } });
		yield* signInThroughHostedOAuth(page, email, password);
		yield* page.goto(getFrontendUrl());
		yield* page.getByRole("button", { name: /^Ask Ryo/ }).click();
		const panel = page.getByRole("complementary", { exact: true, name: "Ryo" });
		yield* panel.getByRole("textbox", { name: "Message Ryo" }).fill("Build me a reading log");
		yield* panel.getByRole("button", { exact: true, name: "Send" }).click();
		yield* page.getByRole("button", { exact: true, name: "Allow sharing" }).click();
		yield* panel
			.getByText("Your reading log draft is ready to preview.", { exact: true })
			.waitFor({ state: "visible" });

		yield* panel.getByText("Plugin draft", { exact: true }).waitFor({ state: "visible" });
		yield* panel.getByRole("button", { exact: true, name: "Open preview" }).click();
		const dialog = page.getByRole("dialog", { name: "Plugin draft" });
		yield* dialog
			.locator("iframe")
			.contentFrame()
			.getByText("No items yet", { exact: true })
			.waitFor({ state: "visible" });

		yield* dialog.getByRole("button", { exact: true, name: "Open full screen" }).click();
		yield* page.waitForURL((url) => url.pathname.startsWith("/plugin-preview/"));
		yield* dialog.waitFor({ state: "hidden" });
		const preview = page.getByTitle("Plugin draft plugin", { exact: true }).contentFrame();
		const empty = preview.getByText("No items yet", { exact: true });
		yield* empty.waitFor({ state: "visible" });
		yield* page.reload();
		yield* empty.waitFor({ state: "visible" });
	}).pipe(PlaywrightSpawner.withBrowser),
);
