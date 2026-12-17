import {
	PLUGIN_CAPTURE_MAX_BYTES,
	PLUGIN_CAPTURE_MAX_EDGE,
	PluginCapture,
} from "@ryot-io/contract/modules/plugins/drafts";
import { Effect, Fiber, Option, Schema, Stream } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";
import { Base64 } from "effect/encoding";

import { startAssistantProvider } from "~/fixtures/kernel/assistant-provider";
import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { assertTaggedError } from "~/support/assertions";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";

const decodeCapture = Schema.decodeUnknownEffect(PluginCapture);
const decodeChatRequest = Schema.decodeUnknownEffect(
	Schema.Struct({
		messages: Schema.Array(
			Schema.Struct({
				role: Schema.String,
				content: Schema.optional(
					Schema.NullOr(
						Schema.Union([
							Schema.String,
							Schema.Array(
								Schema.Union([
									Schema.Struct({ text: Schema.String, type: Schema.Literal("text") }),
									Schema.Struct({
										type: Schema.Literal("image_url"),
										image_url: Schema.Struct({ url: Schema.String }),
									}),
								]),
							),
						]),
					),
				),
			}),
		),
	}),
);
const sentImages = (body: unknown) =>
	decodeChatRequest(body).pipe(
		Effect.map(({ messages }) =>
			messages.flatMap(({ role, content }) =>
				role !== "user" || typeof content !== "object" || content === null
					? []
					: content.flatMap((part) => (part.type === "image_url" ? [part.image_url.url] : [])),
			),
		),
	);

const watchCaptureSave = (page: Playwright.Page) =>
	page.eventStream("response").pipe(
		Stream.filter(
			(response) =>
				response.request().method() === "PUT" &&
				new URL(response.url()).pathname.includes("/captures/"),
		),
		Stream.runHead,
		Effect.map(Option.getOrThrow),
		Effect.flatMap((response) => response.json),
		Effect.flatMap(decodeCapture),
		Effect.forkChild({ startImmediately: true }),
	);

it.live("captures a plugin draft's preview and replaces the capture on recapture", () =>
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
		yield* panel.getByRole("button", { exact: true, name: "Open preview" }).click();
		const dialog = page.getByRole("dialog", { name: "Plugin draft" });
		yield* dialog
			.locator("iframe")
			.contentFrame()
			.getByText("No items yet", { exact: true })
			.waitFor({ state: "visible" });

		const sheet = page.getByRole("dialog", { name: "Preview capture" });
		const capture = Effect.fnUntraced(function* () {
			const saved = yield* watchCaptureSave(page);
			yield* dialog.getByRole("button", { exact: true, name: "Capture" }).click();
			yield* sheet.getByRole("img", { name: "Preview capture" }).waitFor({ state: "visible" });
			return yield* Fiber.join(saved);
		});
		const first = yield* capture();
		expect(yield* sheet.getByRole("button", { exact: true, name: "Send to Ryo" }).count).toBe(0);
		expect(first.layout).toBe("full");
		expect(Math.max(first.width, first.height)).toBeLessThanOrEqual(PLUGIN_CAPTURE_MAX_EDGE);
		const image = yield* client.call((api) =>
			api.plugins.capture({ params: { captureId: first.captureId } }),
		);
		expect([...image.subarray(0, 2)]).toEqual([0xff, 0xd8]);
		expect(image.byteLength).toBeLessThanOrEqual(PLUGIN_CAPTURE_MAX_BYTES);

		yield* sheet.getByRole("button", { exact: true, name: "Close" }).click();
		yield* sheet.waitFor({ state: "hidden" });
		const second = yield* capture();
		expect(second.captureId).not.toBe(first.captureId);
		const replaced = yield* Effect.flip(
			client.call((api) => api.plugins.capture({ params: { captureId: first.captureId } })),
		);
		assertTaggedError(replaced, "PluginNotFoundError");
		expect(replaced.reason).toMatchObject({ code: "capture-not-found" });
		const current = yield* client.call((api) =>
			api.plugins.capture({ params: { captureId: second.captureId } }),
		);
		expect([...current.subarray(0, 2)]).toEqual([0xff, 0xd8]);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("sends captures to Ryo from the draft dialog and from the full-screen preview", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		let round = 0;
		const provider = yield* startAssistantProvider(() =>
			Effect.sync(() => {
				round += 1;
				if (round === 1) {
					return {
						name: "plugin_create",
						arguments: { slug: "reading-log", template: "tracker", name: "Reading log" },
					};
				}
				return { text: round === 2 ? "Your reading log draft is ready to preview." : "Got it." };
			}),
		);
		yield* client.call((api) =>
			api.assistant.configureProvider({
				payload: {
					model: "local",
					imageInput: true,
					api: "openai-compatible",
					baseUrl: `${provider.url}/v1`,
				},
			}),
		);
		const lastImages = () => sentImages(provider.requests.at(-1)?.body);
		const jpegUrl = (captureId: PluginCapture["captureId"]) =>
			client
				.call((api) => api.plugins.capture({ params: { captureId } }))
				.pipe(Effect.map((image) => `data:image/jpeg;base64,${Base64.encode(image)}`));
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 800 } });
		yield* signInThroughHostedOAuth(page, email, password);
		yield* page.goto(getFrontendUrl());
		yield* page.getByRole("button", { name: /^Ask Ryo/ }).click();
		const panel = page.getByRole("complementary", { exact: true, name: "Ryo" });
		yield* panel.getByRole("textbox", { name: "Message Ryo" }).fill("Build me a reading log");
		yield* panel.getByRole("button", { exact: true, name: "Send" }).click();
		yield* page.getByRole("button", { exact: true, name: "Allow sharing" }).click();
		const dialog = page.getByRole("dialog", { name: "Plugin draft" });
		const sheet = page.getByRole("dialog", { name: "Preview capture" });
		const openDraft = Effect.fnUntraced(function* () {
			yield* panel.getByRole("button", { exact: true, name: "Open preview" }).click();
			yield* dialog
				.locator("iframe")
				.contentFrame()
				.getByText("No items yet", { exact: true })
				.waitFor({ state: "visible" });
		});
		const sendCapture = Effect.fnUntraced(function* (
			scope: Playwright.Page | Playwright.Locator,
			note: string,
			replies: number,
		) {
			const saved = yield* watchCaptureSave(page);
			yield* scope.getByRole("button", { exact: true, name: "Capture" }).click();
			yield* sheet.getByRole("img", { name: "Preview capture" }).waitFor({ state: "visible" });
			const capture = yield* Fiber.join(saved);
			yield* sheet.getByRole("textbox", { name: /^Note/ }).fill(note);
			yield* sheet.getByRole("button", { exact: true, name: "Send to Ryo" }).click();
			if (replies === 1) {
				const allow = page.getByRole("button", { name: "Allow screenshots" });
				yield* allow.waitFor();
				const before = provider.requests.length;
				yield* page
					.getByRole("dialog", { name: "Share screenshots?" })
					.getByRole("button", { exact: true, name: "Cancel" })
					.click();
				expect(provider.requests).toHaveLength(before);
				yield* sheet.getByRole("button", { exact: true, name: "Send to Ryo" }).click();
				yield* allow.click();
			}
			yield* sheet.waitFor({ state: "hidden" });
			yield* panel
				.getByRole("article")
				.getByText(note, { exact: true })
				.waitFor({ state: "visible" });
			yield* panel
				.getByText("Got it.", { exact: true })
				.nth(replies - 1)
				.waitFor({ state: "visible" });
			return capture;
		});

		yield* openDraft();
		const full = yield* sendCapture(dialog, "The header is cramped", 1);
		yield* dialog.waitFor({ state: "hidden" });
		yield* panel.getByRole("img", { name: "Preview capture" }).waitFor({ state: "visible" });
		expect(yield* lastImages()).toEqual([yield* jpegUrl(full.captureId)]);

		yield* openDraft();
		yield* dialog.getByRole("radio", { name: "Phone" }).click();
		yield* dialog
			.locator("iframe")
			.contentFrame()
			.getByText("No items yet", { exact: true })
			.waitFor({ state: "visible" });
		const phone = yield* sendCapture(dialog, "And on a phone", 2);
		expect(phone.layout).toBe("phone");
		expect(yield* panel.getByRole("img", { name: "Preview capture" }).count).toBe(2);
		expect(yield* lastImages()).toEqual([yield* jpegUrl(phone.captureId)]);

		yield* openDraft();
		yield* dialog.getByRole("button", { exact: true, name: "Open full screen" }).click();
		yield* page.waitForURL((url) => url.pathname.startsWith("/plugin-preview/"));
		yield* page
			.getByTitle("Plugin draft plugin", { exact: true })
			.contentFrame()
			.getByText("No items yet", { exact: true })
			.waitFor({ state: "visible" });
		const fullScreen = yield* sendCapture(page, "Full screen check", 1);
		expect(yield* panel.getByRole("img", { name: "Preview capture" }).count).toBe(1);
		expect(yield* panel.getByText("And on a phone", { exact: true }).count).toBe(0);
		expect(yield* lastImages()).toEqual([yield* jpegUrl(fullScreen.captureId)]);
		const actions = panel.getByRole("button", { name: "Conversation actions" });
		yield* actions.click();
		const revoke = page.getByRole("menuitem", { name: "Stop sharing screenshots" });
		yield* revoke.waitFor();
		yield* revoke.click();
		yield* actions.click();
		yield* page.getByRole("menuitem", { name: "Rename" }).waitFor();
		yield* revoke.waitFor({ state: "hidden" });
	}).pipe(PlaywrightSpawner.withBrowser),
);
