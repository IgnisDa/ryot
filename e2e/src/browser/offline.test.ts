import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { journalImage, places } from "~/fixtures/kernel/trackers";
import {
	createExerciseEntityFixture,
	openFitnessPage,
	overlay,
	renameDraft,
	seedExerciseWorkout,
} from "~/fixtures/plugins/fitness";
import { requirePresent } from "~/support/assertions";
import { chooseFile, signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { nowIso } from "~/support/time";

it.live(
	"queues a visit and photo offline, then compares a competing correction before saving",
	() =>
		Effect.gen(function* () {
			const { email, client, password } = yield* createAuthenticatedClient();
			const apps = yield* client.call((c) => Effect.succeed(c.applications));
			yield* apps.applyTracker({
				payload: yield* apps.previewTracker({
					payload: { design: places, retired: false, expectedRevision: 0 },
				}),
			});
			const page = yield* (yield* Playwright.Browser).newPage({
				viewport: { width: 390, height: 844 },
			});
			yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/trackers/places" });
			yield* page.getByRole("button", { name: "Log", exact: true }).click();
			const form = page.getByRole("dialog", { name: "Visit" });
			yield* form.getByRole("searchbox", { name: "Place" }).fill("Juniper");
			yield* form.getByRole("button", { name: "Add “Juniper”" }).click();
			const offline = (value: boolean) => page.use((n) => n.context().setOffline(value));
			yield* offline(true);
			yield* form.getByLabel("Notes", { exact: true }).fill("Garden table");
			yield* chooseFile(page, form.getByRole("button", { name: "Add photo" }), {
				name: "photo.jpg",
				mimeType: "image/jpeg",
				buffer: Buffer.from(journalImage, "base64"),
			});
			yield* form.getByText(/uploads when you're back online/).waitFor();
			yield* form.getByRole("button", { name: "Log", exact: true }).click();
			const queued = page.getByText(/Juniper will be sent/);
			yield* queued.waitFor();
			const query = { trackerId: places.id };
			expect((yield* apps.trackerPage({ query })).entries).toHaveLength(0);
			yield* offline(false);
			yield* page.getByRole("radio", { name: "History" }).click();
			const edit = page.getByRole("button", { name: /Edit Juniper,/ });
			yield* edit.waitFor();
			const saved = yield* apps.trackerPage({ query });
			expect(saved.entries).toHaveLength(1);
			const entry = requirePresent(saved.entries[0], "Expected the queued entry");
			expect(entry.answers["images"]).toMatchObject({ kind: "photos" });
			yield* edit.click();
			const dialog = page.getByRole("dialog");
			yield* dialog.getByLabel("Notes", { exact: true }).waitFor();
			yield* offline(true);
			yield* dialog.getByLabel("Notes", { exact: true }).fill("Garden table by the window");
			yield* dialog.getByRole("button", { exact: true, name: "Save changes" }).click();
			yield* queued.waitFor();
			yield* apps.writeTracker({
				payload: {
					expectedRevision: 1,
					trackerId: places.id,
					submittedAt: nowIso(),
					idempotencyKey: yield* randomUuid,
					change: {
						id: entry.id,
						kind: "entry",
						itemId: entry.itemId,
						revision: entry.revision,
						occurredAt: entry.occurredAt,
						answers: { ...entry.answers, notes: "Terrace table" },
					},
				},
			});
			yield* offline(false);
			yield* page.getByText(/changed somewhere else before/).waitFor();
			yield* page.getByRole("button", { exact: true, name: "Resume" }).click();
			yield* dialog.getByText("Terrace table").waitFor();
			yield* dialog.getByRole("button", { name: "Keep yours" }).click();
			yield* dialog.waitFor({ state: "hidden" });
			const latest = yield* apps.trackerPage({ query });
			expect(latest.entries).toHaveLength(1);
			expect(latest.entries[0]?.answers["notes"]).toBe("Garden table by the window");
		}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("finishes a workout offline and receives the saved workout on reconnect", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const { exerciseId } = yield* createExerciseEntityFixture(client, { name: "Bench press" });
		const { workoutId } = yield* seedExerciseWorkout(client, {
			exerciseId,
			name: "Morning session",
			endedAt: "2026-10-01T11:00:00.000Z",
			startedAt: "2026-10-01T10:00:00.000Z",
			sets: [{ properties: { reps: 8, weight: 50 }, occurredAt: "2026-10-01T10:10:00.000Z" }],
		});
		const page = yield* (yield* Playwright.Browser).newPage();
		yield* signInThroughHostedOAuth(page, email, password);
		const frame = yield* openFitnessPage(page, "/e/" + workoutId);
		yield* frame.getByRole("button", { exact: true, name: "Repeat workout" }).click();
		yield* renameDraft(frame, "Workout details", "Afternoon session");
		yield* frame
			.getByRole("button", { exact: true, disabled: false, name: "Complete set 1" })
			.waitFor();
		yield* page.use((n) => n.context().setOffline(true));
		yield* frame.getByRole("button", { exact: true, name: "Complete set 1" }).click();
		yield* frame.getByRole("button", { exact: true, name: "Finish" }).click();
		yield* overlay(frame, "Finish workout?")
			.getByRole("button", { exact: true, name: "Save workout" })
			.click();
		yield* frame.getByText("Waiting to save", { exact: true }).first().waitFor();
		yield* page.use((n) => n.context().setOffline(false));
		yield* page.waitForURL(
			(url) => url.pathname.startsWith("/e/") && url.pathname !== "/e/" + workoutId,
		);
		yield* frame.getByText("Active time", { exact: true }).waitFor();
	}).pipe(PlaywrightSpawner.withBrowser),
);
