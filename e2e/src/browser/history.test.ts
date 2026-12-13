import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { createBuiltinMediaLifecycleFixture } from "~/fixtures/plugins/media";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";

it.live("annotates one viewing on a phone and finds it on desktop", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const movie = yield* createBuiltinMediaLifecycleFixture(client, {
			name: "Before Sunrise",
			entitySchemaSlug: "movie",
		});
		yield* client.call((c) =>
			c.events.create({
				payload: ["13", "19"].map((hour) => ({
					entityId: movie.entityId,
					properties: { timeSpent: 90 },
					occurredAt: `2026-11-01T${hour}:00:00.000Z`,
					eventSchemaSlug: movie.completeEventSchemaSlug,
				})),
			}),
		);
		const browser = yield* Playwright.Browser;
		for (const width of [390, 1280]) {
			const page = yield* browser.newPage({ viewport: { width, height: 844 } });
			yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/history" });
			const movies = page.getByRole("button", { name: "Before Sunrise" });
			yield* movies.nth(1).waitFor();
			expect(yield* movies.count).toBe(2);
			yield* movies.first().click();
			const dialog = page.getByRole("dialog");
			yield* dialog.getByText("This entry", { exact: true }).waitFor();
			if (width === 390) {
				yield* dialog.getByRole("button", { name: "Add field" }).first().click();
				yield* page.getByRole("menuitem", { name: "Several choices" }).click();
				yield* dialog.getByRole("textbox", { name: "Field name" }).fill("Watched with");
				yield* dialog.getByRole("button", { name: "Add choice" }).click();
				yield* dialog.getByRole("textbox", { name: "Choice 1" }).fill("Maya");
				yield* dialog.getByRole("button", { name: "Add follow-up date" }).click();
				yield* dialog.getByRole("button", { exact: true, name: "Done" }).click();
				yield* dialog.getByRole("button", { name: "Maya" }).click();
				yield* dialog.getByRole("button", { name: "Save changes" }).click();
				yield* dialog.getByRole("button", { name: "Save changes" }).waitFor({ state: "hidden" });
			}
			yield* dialog.getByRole("button", { name: "Maya" }).waitFor();
			yield* page.close;
		}
	}).pipe(PlaywrightSpawner.withBrowser),
);
