import type { TrackerWrite } from "@ryot-io/contract/modules/applications/trackers";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { journalImage, places } from "~/fixtures/kernel/trackers";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { nowIso } from "~/support/time";

it.live("launches independent phone starts and keeps the app when following a photo", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const apps = yield* client.call((c) => Effect.succeed(c.applications));
		yield* apps.applyTracker({
			payload: yield* apps.previewTracker({
				payload: { design: places, retired: false, expectedRevision: 0 },
			}),
		});
		const write = Effect.fn(function* (change: typeof TrackerWrite.Type.change) {
			yield* apps.writeTracker({
				payload: {
					change,
					expectedRevision: 1,
					trackerId: places.id,
					submittedAt: nowIso(),
					idempotencyKey: yield* randomUuid,
				},
			});
		});
		yield* apps.uploadPhoto({
			payload: { id: "visit", mime: "image/jpeg", original: journalImage, thumbnail: journalImage },
		});
		yield* write({ id: "cafe", revision: 0, kind: "item", name: "Juniper Café" });
		yield* write({
			id: "visit",
			revision: 0,
			kind: "entry",
			itemId: "cafe",
			occurredAt: "2026-11-09T13:00:00.000Z",
			answers: { images: { kind: "photos", ids: ["visit"] } },
		});
		const trips = yield* apps.changeApp({
			payload: {
				id: "trips",
				kind: "create",
				copyFrom: null,
				tracker: "t:" + places.id,
				settings: { name: "Trips", theme: "light", start: "photos", readOnly: false },
			},
		});
		const tracker = (yield* apps.arrangement()).catalog.find((d) => d.slug === "all-workouts");
		yield* apps.changeApp({
			payload: {
				id: "gym",
				kind: "create",
				copyFrom: null,
				tracker: tracker?.key ?? null,
				settings: { name: "Gym", theme: "dark", readOnly: false, start: "session" },
			},
		});
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 390, height: 844 } });
		yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/applications" });
		yield* page.getByRole("link", { name: "Open Gym" }).click();
		yield* page.getByRole("button", { exact: true, name: "Start" }).click();
		yield* page.getByRole("button", { exact: true, name: "Pause" }).waitFor();
		yield* page.getByRole("button", { name: "Open navigation" }).click();
		yield* page.getByRole("button", { name: "Gym, switch app" }).click();
		yield* page.getByRole("menuitemradio", { name: "Trips" }).click();
		yield* page.getByRole("heading", { name: "Juniper Café" }).waitFor();
		const entry = page.getByRole("list", { name: "Photo journal" }).getByRole("link");
		yield* entry.waitFor();
		yield* entry.click();
		yield* page.getByRole("dialog", { name: "Visit" }).waitFor();
		const app = page.use((n) => n.evaluate(() => new URL(location.href).searchParams.get("app")));
		expect(yield* app).toBe(trips.id);
		yield* page.reload();
		yield* page.waitForURL((url) => url.pathname === "/trackers/places");
		expect(yield* app).toBe(trips.id);
	}).pipe(PlaywrightSpawner.withBrowser),
);
