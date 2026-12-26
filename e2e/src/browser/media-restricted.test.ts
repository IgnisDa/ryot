import { CONTENT_RESTRICTION_HEADER } from "@ryot-io/contract/oauth";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import {
	createAuthenticatedClient,
	createEventFixture,
	listEventSchemas,
	requireEventSchemaBySlug,
} from "~/fixtures/kernel";
import {
	createBuiltinMediaLifecycleFixture,
	findMediaEntitySchema,
	insertLibraryMembership,
	seedGlobalMovieWithCollection,
} from "~/fixtures/plugins/media";
import { mediaPluginFrame } from "~/fixtures/plugins/media/frame";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";

const COVER = `<svg xmlns="http://www.w3.org/2000/svg" width="60" height="90"><rect width="60" height="90" fill="#be123c"/></svg>`;

it.live("shows a saved adult movie to an app-store client only as a restricted movie", () =>
	Effect.gen(function* () {
		const suffix = yield* randomUuid;
		const movieName = `Restricted Tracer ${suffix}`;
		const description = `A plot nobody on mobile reads ${suffix}.`;
		const cover = { type: "remote" as const, url: "https://images.test/restricted-cover.svg" };
		const { email, client, password } = yield* createAuthenticatedClient();
		const seeded = yield* seedGlobalMovieWithCollection(client, {
			movieName,
			withCredits: true,
			siblingName: `Restricted Sibling ${suffix}`,
			collectionName: `Restricted Collection ${suffix}`,
			movieProperties: {
				description,
				runtime: 95,
				publishYear: 2001,
				sexualContent: true,
				images: [{ ...cover, purpose: "cover" }],
			},
		});
		yield* insertLibraryMembership(client, { mediaEntityId: seeded.movie.id });
		const { schema } = yield* findMediaEntitySchema(client, "movie");
		const reviewText = "Private review " + suffix;
		yield* createEventFixture(client, {
			entityId: seeded.movie.id,
			occurredAt: "2026-07-02T10:00:00.000Z",
			properties: { rating: 80, text: reviewText, isSpoiler: false },
			eventSchemaSlug: requireEventSchemaBySlug(
				yield* listEventSchemas(client, schema.reference),
				"review",
			).id,
		});
		yield* createEventFixture(client, {
			entityId: seeded.movie.id,
			properties: { dateUnknown: true },
			occurredAt: "2026-07-01T10:00:00.000Z",
			eventSchemaSlug: requireEventSchemaBySlug(
				yield* listEventSchemas(client, schema.reference),
				"complete",
			).id,
		});

		const browser = yield* Playwright.Browser;
		const store = yield* browser.newContext({
			viewport: { width: 390, height: 844 },
			extraHTTPHeaders: { [CONTENT_RESTRICTION_HEADER]: "restricted" },
		});
		const page = yield* store.newPage;
		const coverRequests: string[] = [];
		yield* page.use((native) =>
			native.context().route(cover.url, (route) => {
				coverRequests.push(route.request().url());
				return route.fulfill({ body: COVER, contentType: "image/svg+xml" });
			}),
		);
		yield* signInThroughHostedOAuth(page, email, password);
		yield* page.goto(`${getFrontendUrl()}/e/${seeded.movie.id}`);
		const media = mediaPluginFrame(page).contentFrame();
		yield* media
			.getByRole("heading", { level: 1, exact: true, name: "Restricted movie" })
			.waitFor({ state: "visible", timeout: 150_000 });
		const header = media.locator("header");
		yield* header.getByText("2001", { exact: true }).waitFor({ state: "visible" });
		yield* header.getByText("1h 35m", { exact: true }).waitFor({ state: "visible" });
		expect(yield* media.getByRole("tab").allTextContents()).toEqual(["Activity"]);
		const record = media.getByRole("list", { name: "Watch record" });
		yield* record.getByText("Finished the movie", { exact: true }).waitFor({ state: "visible" });
		yield* media.getByRole("button", { exact: true, name: "Rate" }).first().click();
		expect(yield* media.getByText(reviewText).count).toBe(0);
		const rating = media.getByRole("dialog");
		yield* rating.waitFor({ state: "visible" });
		expect(yield* rating.locator("textarea").count).toBe(0);
		yield* page.keyboard.press("Escape");
		yield* rating.waitFor({ state: "hidden" });
		yield* media.getByRole("button", { exact: true, name: "Record actions" }).first().click();
		yield* media.getByRole("menuitem", { exact: true, name: "Edit" }).click();
		const score = rating.getByLabel("Rating (out of 100)", { exact: true });
		expect(yield* score.inputValue()).toBe("80");
		yield* score.fill("85");
		yield* rating.getByRole("button", { exact: true, name: "Save" }).click();
		yield* rating.waitFor({ state: "hidden" });
		yield* media
			.getByRole("list", { name: "Watch record" })
			.getByText("85 / 100", { exact: true })
			.waitFor();
		expect(yield* media.getByText(reviewText).count).toBe(0);
		yield* media.getByRole("button", { exact: true, name: "Watched again" }).waitFor();
		yield* media.getByRole("button", { exact: true, name: "More actions" }).click();
		yield* media
			.getByRole("menuitem", { exact: true, name: "Delete your data…" })
			.waitFor({ state: "visible" });
		yield* page.keyboard.press("Escape");
		expect(yield* media.getByText(movieName).count).toBe(0);
		expect(yield* media.getByText(description).count).toBe(0);
		expect(yield* media.locator("img").count).toBe(0);
		expect(yield* media.getByRole("link", { name: /themoviedb/ }).count).toBe(0);
		expect(coverRequests).toEqual([]);

		const web = yield* browser.newPage({ viewport: { width: 1280, height: 900 } });
		yield* signInThroughHostedOAuth(web, email, password);
		yield* web.goto(`${getFrontendUrl()}/e/${seeded.movie.id}`);
		yield* mediaPluginFrame(web)
			.contentFrame()
			.getByRole("heading", { level: 1, exact: true, name: movieName })
			.waitFor({ state: "visible", timeout: 150_000 });
		const original = mediaPluginFrame(web).contentFrame();
		yield* original.getByRole("tab", { exact: true, name: "Activity" }).click();
		yield* original.getByText(reviewText).waitFor();
		yield* original
			.getByRole("list", { name: "Watch record" })
			.getByText("85 / 100", { exact: true })
			.waitFor();
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("labels an explicit song and keeps its details", () =>
	Effect.gen(function* () {
		const name = `Explicit Tracer ${yield* randomUuid}`;
		const { email, client, password } = yield* createAuthenticatedClient();
		const song = yield* createBuiltinMediaLifecycleFixture(client, {
			name,
			entitySchemaSlug: "music",
			properties: { duration: 201, explicitLanguage: true },
		});
		const browser = yield* Playwright.Browser;
		const store = yield* browser.newContext({
			viewport: { width: 390, height: 844 },
			extraHTTPHeaders: { [CONTENT_RESTRICTION_HEADER]: "restricted" },
		});
		const page = yield* store.newPage;
		yield* signInThroughHostedOAuth(page, email, password);
		yield* page.goto(`${getFrontendUrl()}/e/${song.entityId}`);
		const media = mediaPluginFrame(page).contentFrame();
		yield* media
			.getByRole("heading", { name, level: 1, exact: true })
			.waitFor({ state: "visible", timeout: 150_000 });
		const header = media.locator("header");
		yield* header.getByText("Explicit", { exact: true }).waitFor({ state: "visible" });
		yield* header.getByText("3:21", { exact: true }).waitFor({ state: "visible" });
	}).pipe(PlaywrightSpawner.withBrowser),
);
