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
	findMediaEntitySchema,
	insertLibraryMembership,
	seedGlobalMusicWithAlbum,
} from "~/fixtures/plugins/media";
import { mediaPluginFrame } from "~/fixtures/plugins/media/frame";
import { seedGlobalMediaGenres } from "~/fixtures/plugins/media/genres";
import { requirePresent } from "~/support/assertions";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";

const TRACK_COVER = `<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"><rect width="60" height="60" fill="#7c3aed"/></svg>`;

const SIBLING_COVER = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#ea580c"/></svg>`;
const TRACK_COVER_URL = "https://artwork.example.test/music-track.svg";
const SIBLING_COVER_URL = "https://artwork.example.test/music-sibling.svg";

const sectionTitles = (media: Playwright.FrameLocator) =>
	media.locator("section > div > div > h2").allTextContents();

it.live("renders a populated Music detail with its album rail and no watch providers", () =>
	Effect.gen(function* () {
		const frontendUrl = getFrontendUrl();
		const suffix = yield* randomUuid;
		const trackName = `Browser Tracer Track ${suffix}`;
		const siblingName = `Browser Tracer B Side ${suffix}`;
		const albumName = `Browser Tracer Album ${suffix}`;
		const { email, client, password } = yield* createAuthenticatedClient();
		const seeded = yield* seedGlobalMusicWithAlbum(client, {
			albumName,
			trackName,
			siblingName,
			withCredits: true,
			siblingProperties: { images: [{ type: "remote", purpose: "cover", url: SIBLING_COVER_URL }] },
			trackProperties: {
				duration: 222,
				publishYear: 1997,
				providerRating: 92.5,
				byVariousArtists: false,
				productionStatus: "Released",
				description: "A deterministic browser tracer track.",
				images: [{ type: "remote", purpose: "cover", url: TRACK_COVER_URL }],
			},
		});
		yield* seedGlobalMediaGenres({
			entityId: seeded.track.id,
			entitySchemaSlug: "music",
			names: ["Alternative Rock"],
		});
		yield* insertLibraryMembership(client, { mediaEntityId: seeded.track.id });
		const { schema } = yield* findMediaEntitySchema(client, "music");
		const eventSchemas = yield* listEventSchemas(client, schema.reference);
		const completionSchema = requireEventSchemaBySlug(eventSchemas, "complete");
		yield* createEventFixture(client, {
			entityId: seeded.track.id,
			properties: { dateUnknown: true },
			eventSchemaSlug: completionSchema.id,
			occurredAt: "2026-07-01T10:00:00.000Z",
		});
		yield* createEventFixture(client, {
			entityId: seeded.track.id,
			properties: { dateUnknown: true },
			eventSchemaSlug: completionSchema.id,
			occurredAt: "2026-07-08T10:00:00.000Z",
		});

		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({
			locale: "en-US",
			viewport: { width: 1280, height: 900 },
		});
		yield* Effect.forEach(
			[
				{ body: TRACK_COVER, url: TRACK_COVER_URL },
				{ body: SIBLING_COVER, url: SIBLING_COVER_URL },
			],
			({ url, body }) =>
				page.use((raw) =>
					raw.route(url, (route) =>
						route.fulfill({
							body,
							contentType: "image/svg+xml",
							headers: { "access-control-allow-origin": "*" },
						}),
					),
				),
			{ discard: true },
		);
		yield* signInThroughHostedOAuth(page, email, password);
		yield* page.goto(`${frontendUrl}/e/${seeded.track.id}`);
		const frame = mediaPluginFrame(page);
		yield* frame.waitFor({ state: "visible" });
		const media = frame.contentFrame();
		yield* media
			.getByRole("heading", { level: 1, exact: true, name: trackName })
			.waitFor({ state: "visible", timeout: 150_000 });

		const body = media.locator("body");
		const facts = media.locator("header");
		yield* facts.getByText("1997", { exact: true }).waitFor({ state: "visible" });
		yield* facts.getByText("3:42", { exact: true }).waitFor({ state: "visible" });
		yield* body.getByText("Alternative Rock", { exact: true }).waitFor({ state: "visible" });
		yield* body.getByText("Various artists", { exact: true }).waitFor({ state: "visible" });
		yield* body.getByText("Released", { exact: true }).waitFor({ state: "visible" });
		yield* body.getByText("MusicBrainz rating", { exact: true }).waitFor({ state: "visible" });
		expect(yield* body.getByText("Runtime", { exact: true }).count).toBe(0);
		expect(yield* body.getByText("Seasons", { exact: true }).count).toBe(0);
		expect(yield* body.getByText("Episodes", { exact: true }).count).toBe(0);

		yield* media
			.locator("header")
			.getByText("Completed", { exact: true })
			.first()
			.waitFor({ state: "visible" });

		expect(yield* media.getByRole("tab").allTextContents()).toEqual(["Overview", "Activity"]);

		yield* media
			.getByRole("heading", { level: 2, name: `Part of ${albumName}` })
			.waitFor({ state: "visible" });
		expect(yield* sectionTitles(media)).toEqual([
			"Images",
			"Artists & credits",
			"Labels",
			"More like this",
			`Part of ${albumName}`,
		]);
		expect(yield* body.getByText("Where to watch", { exact: true }).count).toBe(0);
		expect(yield* body.getByText("JustWatch", { exact: false }).count).toBe(0);

		const siblingLink = media.getByRole("link", { name: `Open ${siblingName}` });
		yield* siblingLink.waitFor({ state: "visible" });
		const siblingArt = siblingLink.locator("img");
		yield* siblingArt.waitFor({ state: "visible" });
		const siblingSrc = requirePresent(
			yield* siblingArt.getAttribute("src"),
			"Missing album sibling artwork",
		);
		expect(siblingSrc).toBe(SIBLING_COVER_URL);
		expect(yield* media.getByRole("link", { name: `Open ${trackName}` }).count).toBe(0);

		yield* media.getByRole("tab", { name: "Activity" }).click();
		const record = media.getByRole("list", { name: "Listen record" });
		yield* record.waitFor({ state: "visible" });
		expect(yield* record.getByText("Finished the track", { exact: true }).count).toBe(2);
		expect(yield* body.getByText("Coverage", { exact: true }).count).toBe(0);
		yield* body.getByText("Listens", { exact: true }).waitFor({ state: "visible" });
		expect(yield* body.getByText("Watches", { exact: true }).count).toBe(0);
	}).pipe(PlaywrightSpawner.withBrowser),
);
