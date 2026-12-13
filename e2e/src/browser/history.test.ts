import { EventId } from "@ryot-io/contract/schema/brands";
import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { createBuiltinMediaLifecycleFixture } from "~/fixtures/plugins/media";
import { requirePresent } from "~/support/assertions";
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
				payload: ["09", "13"].map((hour) => ({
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
			expect(yield* movies.count).toBe(3);
			yield* movies.nth(1).click();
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
			if (width === 1280) {
				yield* dialog.getByRole("button", { name: "Edit fields" }).first().click();
				yield* dialog.getByRole("button", { name: "Archive field" }).click();
				yield* dialog.getByText("Maya is no longer asked. Earlier entries still count.").waitFor();
				yield* dialog.getByRole("button", { exact: true, name: "Done" }).click();
				yield* dialog.getByRole("button", { name: "Save changes" }).click();
				yield* dialog.getByRole("button", { name: "Save changes" }).waitFor({ state: "hidden" });
				yield* dialog.getByText("14 days after your latest entry with Maya").waitFor();
			}
			yield* page.close;
		}
		const match = yield* client.call((c) => c.applications.history({ query: { search: "Maya" } }));
		const eventId = EventId.make(
			requirePresent(match.entries[0]?.event, "missing annotated entry").target.id,
		);
		yield* client.call((c) => c.events.delete({ params: { eventId } }));
		const page = yield* browser.newPage({ viewport: { width: 390, height: 844 } });
		yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/history" });
		yield* page.getByText("Detached notes", { exact: true }).click();
		yield* page.getByRole("button", { name: "Before Sunrise" }).click();
		yield* page.getByRole("button", { name: "Erase notes" }).click();
		const confirmation = page.getByRole("alertdialog", { name: "Erase these notes?" });
		yield* confirmation.waitFor();
		yield* confirmation.getByRole("button", { name: "Erase notes" }).click();
		yield* confirmation.waitFor({ state: "hidden" });
		expect(
			(yield* client.call((c) => c.applications.history({ query: { source: "detached" } })))
				.entries,
		).toEqual([]);
	}).pipe(PlaywrightSpawner.withBrowser),
);
