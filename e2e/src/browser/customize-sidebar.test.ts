import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient } from "~/fixtures/kernel";
import { requirePresent } from "~/support/assertions";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";

it.live(
	"removes Movies on desktop and opens a direct movie link on a second device without adding it back",
	() =>
		Effect.gen(function* () {
			const { email, client, password } = yield* createAuthenticatedClient();
			const browser = yield* Playwright.Browser;
			const page = yield* browser.newPage({ viewport: { width: 1280, height: 900 } });
			yield* signInThroughHostedOAuth(page, email, password);
			const sidebar = page.getByTestId("desktop-sidebar");
			const openMorePages = () =>
				sidebar.getByRole("button", { exact: true, name: "More pages" }).click();
			yield* openMorePages();
			const movies = sidebar.getByRole("link", { exact: true, name: "Movies" });
			const href = requirePresent(yield* movies.getAttribute("href"), "Missing Movies link");
			const editPages = sidebar.getByRole("button", { name: "Edit Pages section" });
			yield* editPages.click();
			yield* page.getByRole("button", { exact: true, name: "Remove Movies" }).click();
			yield* page.getByRole("button", { name: "Save navigation" }).click();
			yield* editPages.waitFor();
			yield* openMorePages();
			yield* sidebar.getByRole("link", { exact: true, name: "Books" }).waitFor();
			expect(yield* movies.count).toBe(0);
			const phone = yield* browser.newPage({ viewport: { width: 390, height: 844 } });
			yield* signInThroughHostedOAuth(phone, email, password, { entryPath: href });
			yield* phone.waitForURL((url) => url.pathname === href);
			const stored = yield* client.call((api) => api.applications.arrangement());
			const movie = requirePresent(
				stored.catalog.find((row) => row.href === href),
				"Missing authorized movie destination",
			);
			expect(stored.active).not.toContain(movie.key);
			yield* page.reload();
			yield* openMorePages();
			yield* sidebar.getByRole("link", { exact: true, name: "Books" }).waitFor();
			expect(yield* movies.count).toBe(0);
			yield* page.keyboard.press("ControlOrMeta+K");
			const search = page.getByRole("dialog", { name: "Command center" });
			yield* search.getByRole("combobox", { name: "Search commands" }).fill("Movies");
			const wider = search.getByRole("option", { name: /Search everywhere for/ });
			yield* wider.waitFor();
			yield* search
				.getByRole("option", { exact: true, name: "Books" })
				.waitFor({ state: "detached" });
			const result = search.getByRole("option", { exact: true, name: "Movies" });
			expect(yield* result.count).toBe(0);
			yield* wider.click();
			yield* result.waitFor();
			yield* result.click();
			yield* page.waitForURL((url) => url.pathname === href);
			expect(yield* movies.count).toBe(0);
		}).pipe(PlaywrightSpawner.withBrowser),
);
