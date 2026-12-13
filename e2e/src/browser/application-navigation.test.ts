import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient } from "~/fixtures/kernel";
import { requirePresent } from "~/support/assertions";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { nowIso } from "~/support/time";

it.live("opens one ordered set of Media and Fitness pages from Home", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const arrangement = yield* client.call((api) => api.applications.arrangement());
		const picked = ["all-books", "all-workouts", "all-measurements"].map((slug) =>
			requirePresent(
				arrangement.catalog.find((row) => row.slug === slug),
				slug,
			),
		);
		const idempotencyKey = yield* randomUuid;
		yield* client.call((api) =>
			api.applications.replaceSelection({
				payload: {
					idempotencyKey,
					submittedAt: nowIso(),
					expectedRevision: arrangement.revision,
					selection: picked.map((row) => row.key),
				},
			}),
		);
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 900 } });
		yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/" });
		yield* page.waitForURL((url) => url.pathname === "/home");
		const sidebar = page.getByTestId("desktop-sidebar");
		const links = sidebar.locator('a[href^="/v/p/"]');
		yield* links.first().waitFor();
		expect(yield* links.allInnerTexts()).toEqual(["Books", "Workouts", "Measurements"]);
		for (const target of picked.slice(0, 2)) {
			yield* sidebar.locator(`a[href="${target.href}"]`).click();
			yield* page.waitForURL((url) => url.pathname === target.href);
			yield* sidebar.getByRole("link", { exact: true, name: "Home" }).click();
			yield* page.waitForURL((url) => url.pathname === "/home");
		}
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("starts from a small choice of pages or keeps the suggestions", () =>
	Effect.gen(function* () {
		const { client, email, password } = yield* createAuthenticatedClient();
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 900 } });
		yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/" });
		const choose = page.getByRole("button", { name: "Choose pages" });
		yield* choose.click();
		yield* page.getByRole("button", { name: "Keep suggested" }).click();
		expect((yield* client.call((api) => api.applications.arrangement())).selection).toBeNull();
		yield* choose.click();
		for (const name of ["Books", "Movies", "Workouts", "Measurements"]) {
			yield* page.getByRole("checkbox", { exact: true, name }).click();
		}
		yield* page.getByRole("button", { name: "Use 4 pages" }).click();
		yield* choose.waitFor({ state: "detached" });
		const actual = yield* client.call((api) => api.applications.arrangement());
		expect(actual.selection).toHaveLength(4);
		expect(
			actual.catalog
				.filter((row) => actual.active.includes(row.key))
				.map((row) => row.slug)
				.sort(),
		).toEqual(["all-books", "all-measurements", "all-movies", "all-workouts"]);
	}).pipe(PlaywrightSpawner.withBrowser),
);
