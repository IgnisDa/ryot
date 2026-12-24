import { EventSchemaSlug } from "@ryot-io/contract/schema/brands";
import { Effect, Option } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient, listEventsForEntity, pollUntil } from "~/fixtures/kernel";
import { createBuiltinMediaLifecycleFixture } from "~/fixtures/plugins/media";
import { mediaPluginFrame, openActivityLog } from "~/fixtures/plugins/media/frame";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";

const box = (locator: Playwright.Locator) =>
	locator
		.boundingBox()
		.pipe(Effect.map((value) => Option.getOrThrowWith(value, () => new Error("Missing box"))));

it.live(
	"records playthroughs of a game on two platforms, finishes one, and edits its platform",
	() =>
		Effect.gen(function* () {
			const { email, client, password } = yield* createAuthenticatedClient();
			const { entityId } = yield* createBuiltinMediaLifecycleFixture(client, {
				entitySchemaSlug: "video-game",
				properties: {
					platformReleases: [
						{ name: "Dreamcast", releaseDate: null, releaseRegion: null },
						{ releaseDate: null, releaseRegion: null, name: "Nintendo Switch 2" },
					],
				},
			});
			const readProperties = (eventSchemaSlug: "progress" | "complete") =>
				listEventsForEntity(client, entityId, undefined, 100, {
					eventSchemaSlug: EventSchemaSlug.make(eventSchemaSlug),
				}).pipe(Effect.map((events) => events.map(({ properties }) => properties)));

			const browser = yield* Playwright.Browser;
			const page = yield* browser.newPage({ viewport: { width: 390, height: 844 } });
			yield* signInThroughHostedOAuth(page, email, password);
			yield* page.goto(`${getFrontendUrl()}/e/${entityId}`);
			const media = mediaPluginFrame(page).contentFrame();
			yield* media
				.getByRole("button", { exact: true, name: "Start playing" })
				.waitFor({ state: "visible", timeout: 150_000 });

			const dialog = media.getByRole("dialog", { name: "Log activity" });
			const toggle = (name: string) => dialog.getByRole("button", { name, exact: true });
			const logProgress = (platform: string, amount: string) =>
				Effect.gen(function* () {
					yield* openActivityLog(media);
					yield* dialog.getByRole("radio", { name: "Progress" }).click();
					yield* toggle("Add an amount").click();
					yield* dialog.getByLabel("How far along?").fill(amount);
					yield* toggle(platform).click();
					yield* toggle("Save progress").click();
					yield* dialog.waitFor({ state: "hidden" });
				});

			yield* logProgress("Nintendo Switch 2", "30");
			yield* logProgress("PC", "60");
			yield* pollUntil(
				"both playthroughs",
				readProperties("progress").pipe(Effect.map((items) => (items.length === 2 ? items : null))),
			);

			yield* openActivityLog(media);
			yield* dialog.getByRole("radio", { name: "Finished" }).click();
			yield* toggle("Dreamcast").waitFor({ state: "visible" });
			const buttons = yield* dialog.getByRole("button").allTextContents();
			const suggested = ["Dreamcast", "Nintendo Switch 2", "PC"];
			expect(buttons.filter((name) => suggested.includes(name))).toEqual(suggested);
			const sheet = yield* box(dialog);
			for (const name of ["Dreamcast", "Steam Deck", "Physical", "Mark as played"]) {
				const control = yield* box(toggle(name));
				expect(control.x).toBeGreaterThanOrEqual(sheet.x);
				expect(control.x + control.width).toBeLessThanOrEqual(sheet.x + sheet.width);
			}
			yield* toggle("Dreamcast").click();
			yield* toggle("PC").click();
			yield* toggle("Steam").click();
			yield* dialog
				.getByText("How much you finished", { exact: true })
				.waitFor({ state: "visible" });
			yield* dialog.getByRole("radio", { name: "Main + extras" }).click();
			yield* dialog.getByLabel("Hours").fill("12");
			yield* toggle("Mark as played").click();
			yield* media
				.getByRole("dialog", { name: "Rate or review" })
				.getByRole("button", { exact: true, name: "Close review" })
				.click();
			const [finished] = yield* pollUntil(
				"the finished playthrough",
				readProperties("complete").pipe(Effect.map((items) => (items.length === 0 ? null : items))),
			);
			expect(finished).toMatchObject({
				platform: "PC",
				timeSpent: 720,
				consumedOn: ["Steam"],
				completionExtent: "mainAndExtras",
			});

			yield* media.getByRole("tab", { exact: true, name: "Activity" }).click();
			yield* media
				.getByText("PC · Steam · Main + extras", { exact: true })
				.waitFor({ state: "visible" });
			yield* media.getByRole("button", { exact: true, name: "Record actions" }).first().click();
			yield* media.getByRole("menuitem", { exact: true, name: "Edit" }).click();
			const edit = media.getByRole("dialog", { name: "Edit activity" });
			yield* edit.getByRole("button", { exact: true, name: "Nintendo Switch 2" }).click();
			yield* edit.getByRole("button", { exact: true, name: "Save changes" }).click();
			yield* edit.waitFor({ state: "hidden" });
			yield* media
				.getByText("Nintendo Switch 2 · Steam · Main + extras", { exact: true })
				.waitFor({ state: "visible" });
			expect(yield* readProperties("complete")).toMatchObject([
				{ timeSpent: 720, platform: "Nintendo Switch 2", completionExtent: "mainAndExtras" },
			]);
		}).pipe(PlaywrightSpawner.withBrowser),
);
