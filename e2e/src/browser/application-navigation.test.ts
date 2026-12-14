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
		yield* sidebar.getByText("More pages", { exact: true }).click();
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
		yield* page.getByRole("heading", { name: "What would you like to track?" }).waitFor();
		const sidebar = page.getByTestId("desktop-sidebar");
		for (const name of ["Media", "Fitness", "Calendar"]) {
			yield* sidebar.getByRole("link", { name, exact: true }).waitFor();
		}
		const choose = page.getByRole("button", { name: /Choose what you track/ });
		yield* choose.click();
		yield* page.getByRole("button", { name: "Keep suggested" }).click();
		expect((yield* client.call((api) => api.applications.arrangement())).selection).toBeNull();
		yield* choose.click();
		for (const name of ["Books", "Movies", "Workouts", "Measurements"]) {
			yield* page.getByRole("checkbox", { name, exact: true }).click();
		}
		yield* page.getByRole("button", { name: "Use 4 pages" }).click();
		yield* page.getByRole("button", { name: "Keep suggested" }).waitFor({ state: "detached" });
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
		yield* shown.getByText("On Home", { exact: true }).waitFor();
		yield* movies.click();
		yield* page.getByRole("menuitem", { exact: true, name: "Edit" }).click();
		yield* page.getByRole("button", { name: "Add field" }).click();
		yield* page.getByRole("menuitem", { exact: true, name: "Text" }).click();
		yield* page.getByLabel("Field name").fill("Recommended by");
		yield* page.getByRole("button", { name: "Save changes" }).click();
		yield* page.getByText("Changes saved.", { exact: true }).waitFor();
		const phone = yield* browser.newPage({ viewport: { width: 390, height: 844 } });
		yield* signInThroughHostedOAuth(phone, email, password, { entryPath: "/home" });
		const bar = phone.getByTestId("phone-bar");
		yield* bar.getByRole("button", { exact: true, name: "Record" }).click();
		const log = phone.getByRole("dialog", { name: "Log", exact: true });
		yield* log.getByRole("link", { name: "Record in Books" }).waitFor();
		yield* log.getByRole("button", { name: "Close" }).click();
		yield* log.waitFor({ state: "detached" });
		const record = phone.getByRole("link", { name: "Record in Movies" });
		yield* record.waitFor();
		yield* record.click();
		yield* phone.getByRole("dialog", { exact: true, name: "Add from a provider" }).waitFor();
		yield* phone.goto(`${getFrontendUrl()}/home`);
		yield* phone.getByRole("button", { name: "Options for Movies" }).click();
		yield* phone.getByRole("menuitem", { name: "Remove from Home" }).click();
		yield* phone.getByRole("button", { name: "Options for Movies" }).waitFor({ state: "detached" });
		yield* record.waitFor();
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

it.live("continues a title from Home and respects a hidden tracker", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const movie = yield* createBuiltinMediaLifecycleFixture(client, { entitySchemaSlug: "movie" });
		yield* createEventFixture(client, {
			occurredAt: nowIso(),
			entityId: movie.entityId,
			properties: { progressPercent: 40 },
			eventSchemaSlug: movie.progressEventSchemaSlug,
		});
		yield* waitForLibrarySummary(client, movie.entityId);
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const journal = yield* apps.journal();
		expect(journal.ongoing.map((item) => [item.entityId, item.progress])).toEqual([
			[movie.entityId, 40],
		]);
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage();
		yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/home" });
		yield* page.getByRole("button", { name: "Update progress" }).click();
		const dialog = page.getByRole("dialog");
		yield* dialog.getByRole("spinbutton").fill("62");
		yield* dialog.getByRole("button", { name: "Update progress" }).click();
		yield* page.locator('[role="progressbar"][aria-valuenow="62"]').waitFor();
		yield* page.getByRole("list", { name: "Recently" }).getByText("62%", { exact: true }).waitFor();
		expect((yield* apps.journal()).ongoing[0]?.progress).toBe(62);
		yield* page.locator(`a[href="/e/${movie.entityId}"]`).click();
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
		expect(yield* apps.journal()).toEqual({ recent: [], ongoing: [], memories: [] });
	}).pipe(PlaywrightSpawner.withBrowser),
);

const luminance = (rgb: string) => {
	const channels = rgb.match(/\d+/g)?.map(Number) ?? [];
	if (channels.length !== 3) {
		throw new Error("Expected an opaque RGB color");
	}
	return channels.reduce((sum, c, i) => {
		const s = c / 255;
		return (
			sum +
			([0.2126, 0.7152, 0.0722][i] ?? 0) * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4)
		);
	}, 0);
};
const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

it.live("saves a first note on a phone without configuring a tracker", () =>
	Effect.gen(function* () {
		const { email, password } = yield* createAuthenticatedClient();
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 390, height: 844 } });
		yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/home" });
		yield* page.getByRole("textbox", { name: "Today’s note" }).fill("First light");
		yield* page.reload();
		expect(yield* page.getByRole("textbox", { name: "Today’s note" }).inputValue()).toBe(
			"First light",
		);
		yield* page.getByRole("button", { name: "Save note" }).click();
		yield* page.getByText("First light", { exact: true }).waitFor();
		for (const colorScheme of ["dark", "light"] as const) {
			yield* page.use((native) => native.emulateMedia({ colorScheme, reducedMotion: "reduce" }));
			const name = colorScheme === "dark" ? "Journal" : "Today";
			const segment = page.getByRole("radio", { name, exact: true });
			yield* segment.click();
			const colors = yield* segment.evaluate((element) => {
				const style = getComputedStyle(element);
				const parent = element.closest('[role="radiogroup"]');
				if (!parent || element.getAttribute("aria-checked") !== "true") {
					throw new Error("Missing selected segment");
				}
				return {
					text: style.color,
					fill: style.backgroundColor,
					track: getComputedStyle(parent).backgroundColor,
				};
			});
			const fill = luminance(colors.fill);
			expect(fill > 0.5).toBe(colorScheme === "dark");
			expect(contrast(fill, luminance(colors.text))).toBeGreaterThanOrEqual(4.5);
			expect(contrast(fill, luminance(colors.track))).toBeGreaterThanOrEqual(3);
		}
		yield* page.getByRole("radio", { exact: true, name: "Journal" }).click();
		yield* page.getByText("First light", { exact: true }).waitFor();
	}).pipe(PlaywrightSpawner.withBrowser),
);
