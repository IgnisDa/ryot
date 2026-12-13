import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { diary } from "~/fixtures/kernel/trackers";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { nowIso } from "~/support/time";

it.live("logs from a private tracker on the phone and shows the previous answer on desktop", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const proposal = yield* apps.previewTracker({
			payload: { design: diary, retired: false, expectedRevision: 0 },
		});
		yield* apps.applyTracker({ payload: proposal });
		yield* apps.writeTracker({
			payload: {
				trackerId: diary.id,
				expectedRevision: 1,
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
				change: { id: "cafe", revision: 0, kind: "item", name: "Corner Cafe" },
			},
		});
		const browser = yield* Playwright.Browser;
		for (const width of [390, 1280]) {
			const page = yield* browser.newPage({ viewport: { width, height: 844 } });
			yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/trackers/meals" });
			const cafe = page.getByRole("button", { exact: true, name: "Corner Cafe" });
			yield* cafe.waitFor();
			yield* cafe.click();
			const history = page.getByRole("dialog", { name: "Corner Cafe" });
			yield* history.getByRole("button", { name: "Log", exact: true }).click();
			const form = page.getByRole("dialog", { name: "Visit" });
			const order = form.getByRole("textbox", { name: "Order" });
			yield* order.waitFor();
			expect(yield* order.inputValue()).toBe("");
			if (width === 1280) {
				yield* form.getByText("Soup", { exact: true }).waitFor();
			}
			const answer = width === 390 ? "Soup" : "Rice";
			yield* order.fill(answer);
			yield* form.getByRole("radio", { exact: true, name: width === 390 ? "No" : "Yes" }).click();
			yield* form.getByRole("button", { name: "Log", exact: true }).click();
			yield* form.waitFor({ state: "detached" });
			yield* history.getByText(answer, { exact: true }).first().waitFor();
			if (width === 390) {
				yield* history.getByRole("button", { name: /Share answers from Corner Cafe/ }).click();
				const sharing = page.getByRole("dialog", { name: "Share answers" });
				yield* sharing.getByRole("radio", { name: "Ryo" }).click();
				yield* sharing.getByRole("checkbox", { name: /^Order/ }).click();
				yield* sharing.getByRole("button", { exact: true, name: "Share" }).click();
				yield* sharing.waitFor({ state: "detached" });
			}
		}
		expect(
			(yield* apps.trackerPage({ query: { trackerId: diary.id } })).entries.map(
				(row) => row.answers,
			),
		).toEqual([
			{ return: true, order: "Rice" },
			{ order: "Soup", return: false },
		]);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("creates a second kind of tracker by hand from the sidebar", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 900 } });
		yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/trackers" });
		yield* page.getByRole("button", { exact: true, name: "Add tracker" }).first().click();
		const create = page.getByRole("link", { name: /Create a tracker/ });
		yield* create.waitFor();
		yield* create.click();
		for (const [name, value] of [
			["Name", "Coffee journal"],
			["Item name", "Bean"],
			["Entry name", "Tasting"],
		] as const) {
			yield* page.getByRole("textbox", { name, exact: true }).fill(value);
		}
		yield* page.getByRole("button", { name: "Add field" }).click();
		yield* page.getByRole("menuitem", { exact: true, name: "Text" }).click();
		yield* page.getByRole("textbox", { exact: true, name: "Field name" }).fill("Notes");
		yield* page.getByRole("button", { name: "Review tracker" }).click();
		yield* page.getByRole("heading", { name: "Review new tracker" }).waitFor();
		yield* page.getByRole("button", { exact: true, name: "Create tracker" }).click();
		yield* page.getByRole("heading", { name: "Coffee journal" }).waitFor();
		expect((yield* client.call((api) => api.applications.trackers()))[0]?.fields[0]?.name).toBe(
			"Notes",
		);
	}).pipe(PlaywrightSpawner.withBrowser),
);
