import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient, createEventFixture, pollUntil } from "~/fixtures/kernel";
import {
	createBuiltinMediaLifecycleFixture,
	waitForLibrarySummary,
} from "~/fixtures/plugins/media";
import { requirePresent } from "~/support/assertions";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";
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
		const { email, client, password } = yield* createAuthenticatedClient();
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 900 } });
		yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/" });
		yield* page.getByRole("heading", { name: "Get started" }).waitFor();
		const sidebar = page.getByTestId("desktop-sidebar");
		for (const name of ["Books", "Movies", "Workouts", "Measurements", "Calendar"]) {
			yield* sidebar.getByRole("link", { name, exact: true }).waitFor();
		}
		expect(yield* sidebar.getByRole("link", { exact: true, name: "Media" }).count).toBe(0);
		const initial = yield* client.call((api) => api.applications.arrangement());
		const payload = {
			submittedAt: nowIso(),
			idempotencyKey: yield* randomUuid,
			expectedRevision: initial.revision,
			selection: ["all-books", "all-movies", "all-workouts", "all-measurements"].map(
				(slug) =>
					requirePresent(
						initial.catalog.find((row) => row.slug === slug),
						slug,
					).key,
			),
		};
		yield* client.call((api) => api.applications.replaceSelection({ payload }));
		const actual = yield* client.call((api) => api.applications.arrangement());
		expect(actual.selection).toHaveLength(4);
		expect(
			actual.catalog
				.filter((row) => actual.active.includes(row.key))
				.map((row) => row.slug)
				.sort(),
		).toEqual(["all-books", "all-measurements", "all-movies", "all-workouts"]);
		yield* page.goto(`${getFrontendUrl()}/trackers`);
		const shown = page.getByRole("region", { name: "Shown trackers" });
		const actions = shown.getByRole("button", { name: /^Options for / });
		yield* actions.first().waitFor();
		expect(yield* actions.count).toBe(4);
		yield* page.getByRole("button", { name: "Show Exercises" }).click();
		yield* shown.getByRole("button", { name: "Options for Exercises" }).waitFor();
		expect(yield* actions.count).toBe(5);
		const movies = shown.getByRole("button", { name: "Options for Movies" });
		yield* movies.click();
		yield* page.getByRole("menuitem", { name: "Pin to Home" }).click();
		yield* shown.getByText("Pinned to Home", { exact: true }).waitFor();
		const phone = yield* browser.newPage({ viewport: { width: 390, height: 844 } });
		yield* signInThroughHostedOAuth(phone, email, password, { entryPath: "/home" });
		const bar = phone.getByTestId("phone-bar");
		yield* bar.getByRole("link", { name: "Movies" }).waitFor();
		expect(yield* bar.getByRole("link").allInnerTexts()).toEqual(["Home", "Books", "Movies"]);
		yield* phone.getByRole("button", { exact: true, name: "Log" }).click();
		const log = phone.getByRole("dialog", { name: "Log", exact: true });
		yield* log.getByRole("link", { name: "Log to Books" }).waitFor();
		yield* log.getByRole("button", { name: "Close" }).click();
		yield* log.waitFor({ state: "detached" });
		const record = phone.getByRole("link", { name: "Log to Movies" });
		yield* record.waitFor();
		yield* record.click();
		yield* phone.getByRole("dialog", { exact: true, name: "Add to library" }).waitFor();
		expect((yield* client.call((api) => api.applications.arrangement())).active).toHaveLength(5);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("remembers page controls across devices without saving a shared link's overrides", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const arrangement = yield* client.call((api) => api.applications.arrangement());
		const { href } = requirePresent(
			arrangement.catalog.find((row) => row.slug === "all-movies"),
			"Movies",
		);
		const browser = yield* Playwright.Browser;
		const movie = yield* createBuiltinMediaLifecycleFixture(client, { entitySchemaSlug: "movie" });
		yield* createEventFixture(client, {
			properties: {},
			occurredAt: nowIso(),
			entityId: movie.entityId,
			eventSchemaSlug: movie.backlogEventSchemaSlug,
		});
		yield* waitForLibrarySummary(client, movie.entityId);
		const phone = yield* browser.newPage();
		yield* signInThroughHostedOAuth(phone, email, password, { entryPath: href });
		const controls = phone.locator("iframe").contentFrame();
		yield* controls.getByRole("button", { name: /^Filters/ }).click();
		yield* controls.getByRole("combobox", { name: /^Sort by/ }).click();
		yield* controls.getByRole("option", { exact: true, name: "Your rating" }).click();
		yield* phone.waitForURL((url) => url.searchParams.get("sort") === "userRating-desc");
		yield* phone.keyboard.press("Escape");
		yield* controls.getByRole("radio", { name: "Table view" }).click();
		const read = () => client.call((api) => api.applications.pagePreference({ query: { href } }));
		const saved = yield* pollUntil(
			"saved page controls",
			read().pipe(
				Effect.map((current) =>
					current?.sort === "userRating-desc" && current.layout === "table" ? current : null,
				),
			),
		);
		const laptop = yield* browser.newPage();
		yield* signInThroughHostedOAuth(laptop, email, password, { entryPath: href });
		const other = laptop.locator("iframe").contentFrame();
		yield* other.getByRole("radio", { checked: true, name: "Table view" }).waitFor();
		yield* other.getByRole("button", { name: /^Filters/ }).click();
		yield* other.getByRole("button", { name: "Sort direction: Highest first" }).waitFor();
		yield* laptop.goto(`${getFrontendUrl()}${href}?sort=userRating-asc&layout=grid`);
		yield* other.getByRole("radio", { checked: true, name: "Grid view" }).waitFor();
		yield* other.getByRole("button", { name: /^Filters/ }).click();
		yield* other.getByRole("button", { name: "Sort direction: Lowest first" }).waitFor();
		expect(yield* read()).toEqual(saved);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("continues a title from Home and remembers it without a tracker in the navigation", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const name = `Continued ${yield* randomUuid}`;
		const movie = yield* createBuiltinMediaLifecycleFixture(client, {
			name,
			entitySchemaSlug: "movie",
		});
		yield* createEventFixture(client, {
			occurredAt: nowIso(),
			entityId: movie.entityId,
			properties: { progressPercent: 40 },
			eventSchemaSlug: movie.progressEventSchemaSlug,
		});
		yield* waitForLibrarySummary(client, movie.entityId);
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 480 } });
		yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/home" });
		yield* page.getByRole("list", { name: "Recently" }).getByText("Watched 40%").waitFor();
		const sections = page.locator('iframe[title="Home plugin"]').contentFrame();
		yield* sections.locator('[role="progressbar"][aria-valuenow="40"]').waitFor();
		const home = page.locator("main");
		yield* home.evaluate((main) => main.scrollTo(0, 0));
		yield* sections.getByRole("link", { name: `Open ${name}` }).hover();
		yield* page.mouse.wheel(0, 400);
		yield* pollUntil(
			"Home scrolled from its sections",
			home.evaluate((main) => (main.scrollTop > 0 ? main.scrollTop : null)),
		);
		yield* sections.getByRole("link", { name: `Open ${name}` }).click();
		yield* page.waitForURL((url) => url.pathname === "/e/" + movie.entityId);
		const current = yield* apps.arrangement();
		yield* apps.replaceSelection({
			payload: {
				selection: [],
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
				expectedRevision: current.revision,
			},
		});
		expect((yield* apps.journal()).recent).toMatchObject([{ title: name }]);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("saves a first note on a phone without configuring a tracker", () =>
	Effect.gen(function* () {
		const { email, password } = yield* createAuthenticatedClient();
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 390, height: 844 } });
		yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/home" });
		yield* page.getByRole("textbox", { name: "Today's note" }).fill("First light");
		yield* page.reload();
		expect(yield* page.getByRole("textbox", { name: "Today's note" }).inputValue()).toBe(
			"First light",
		);
		yield* page.getByRole("button", { name: "Save note" }).click();
		yield* page.getByRole("link", { exact: true, name: "First light" }).waitFor();
		yield* page.getByRole("heading", { name: "Recently" }).waitFor();

		const home = page.url();
		yield* page.goto("about:blank");
		yield* page.goto(home);
		const bar = page.getByRole("navigation", { name: "Quick navigation" });
		yield* bar.getByRole("button", { name: "More" }).click();
		const drawer = page.getByRole("dialog", { name: "Navigation" });
		yield* drawer.waitFor();
		yield* page.goBack();
		yield* drawer.waitFor({ state: "hidden" });
		expect(page.url()).toBe(home);

		yield* bar.getByRole("button", { name: "Search" }).click();
		const search = page.getByRole("dialog", { name: "Command center" });
		yield* search.waitFor();
		yield* page.goBack();
		yield* search.waitFor({ state: "hidden" });
		expect(page.url()).toBe(home);

		yield* page.getByRole("link", { exact: true, name: "First light" }).click();
		yield* page.waitForURL((url) => url.pathname === "/trackers/personal-journal");
		yield* page.goBack();
		yield* page.waitForURL(home);
		yield* bar.getByRole("button", { name: "More" }).click();
		yield* drawer.waitFor();
		yield* page.goBack();
		yield* drawer.waitFor({ state: "hidden" });
		yield* page.goForward();
		yield* page.waitForURL((url) => url.pathname === "/trackers/personal-journal");
		yield* page.goBack();
		yield* page.waitForURL(home);

		yield* page.goBack();
		yield* page.waitForURL("about:blank");
	}).pipe(PlaywrightSpawner.withBrowser),
);
