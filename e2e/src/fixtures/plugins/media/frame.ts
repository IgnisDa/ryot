import { Effect } from "effect";
import type { Playwright } from "effect-playwright";

export const mediaPluginFrame = (page: Playwright.Page, options?: { readonly visible?: boolean }) =>
	page.locator(
		options?.visible ? 'iframe[title="Media plugin"]:visible' : 'iframe[title="Media plugin"]',
	);

/** Opens the full log form from a title page's menu, beside its one-press buttons. */
export const openActivityLog = Effect.fn(function* (media: Playwright.FrameLocator) {
	yield* media.getByRole("button", { exact: true, name: "More actions" }).click();
	yield* media.getByRole("menuitem", { exact: true, name: "Log activity" }).click();
});
