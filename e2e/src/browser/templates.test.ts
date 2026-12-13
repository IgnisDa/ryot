import { TrackerTemplate } from "@ryot-io/contract/modules/applications/templates";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect, Fiber, FileSystem, Option, Schema, Stream } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { places } from "~/fixtures/kernel/trackers";
import { chooseFile, signInThroughHostedOAuth } from "~/support/browser";
import { assert, expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";
import { nowIso } from "~/support/time";

it.live(
	"downloads a tracker and reviews a suggested report before updating a recipient's app",
	() =>
		Effect.gen(function* () {
			const author = yield* createAuthenticatedClient();
			const apps = yield* author.client.call((c) => Effect.succeed(c.applications));
			yield* apps.applyTracker({
				payload: yield* apps.previewTracker({
					payload: { design: places, retired: false, expectedRevision: 0 },
				}),
			});
			const browser = yield* Playwright.Browser;
			const original = yield* browser.newPage({ viewport: { width: 1280, height: 850 } });
			yield* signInThroughHostedOAuth(original, author.email, author.password, {
				entryPath: "/applications",
			});
			yield* original.getByRole("button", { name: "Share tracker" }).click();
			const download = original.getByRole("button", { exact: true, name: "Download" });
			yield* download.waitFor();
			const file = yield* original
				.eventStream("download")
				.pipe(Stream.runHead, Effect.forkChild({ startImmediately: true }));
			yield* download.click();
			const path = Option.getOrThrow(yield* Option.getOrThrow(yield* Fiber.join(file)).path);
			assert(path !== null);
			const bytes = yield* (yield* FileSystem.FileSystem).readFile(path);
			const template = yield* Schema.decodeEffect(Schema.fromJsonString(TrackerTemplate))(
				new TextDecoder().decode(bytes),
			);
			const { email, client, password } = yield* createAuthenticatedClient();
			const page = yield* browser.newPage({ viewport: { width: 390, height: 844 } });
			yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/applications" });
			const button = (name: string) => page.getByRole("button", { name, exact: true });
			const load = (buffer: Buffer) =>
				chooseFile(page, button("Import tracker"), {
					buffer,
					name: "Places.json",
					mimeType: "application/json",
				});
			yield* load(Buffer.from(bytes));
			yield* page.getByRole("textbox", { exact: true, name: "Name" }).fill("Weekend trips");
			yield* button("Review").click();
			yield* button("Import").waitFor();
			yield* button("Import").click();
			yield* button("Edit Weekend trips").waitFor();
			yield* page.reload();
			const revised = yield* Schema.encodeEffect(Schema.fromJsonString(TrackerTemplate))({
				...template,
				permissions: { report: true },
				design: { ...template.design, entryName: "Stop" },
			});
			yield* load(Buffer.from(revised));
			yield* page.getByRole("radio", { name: "Update Weekend trips" }).click();
			yield* button("Review").click();
			yield* button("Decline suggestion").click();
			yield* page.getByText("Suggestion declined.", { exact: false }).waitFor();
			yield* button("Update app").click();
			yield* page.getByRole("dialog").waitFor({ state: "hidden" });
			const owner = yield* client.call((c) => Effect.succeed(c.applications));
			const [tracker] = yield* owner.trackers();
			assert(tracker);
			expect(tracker.entryName).toBe("Stop");
			const field = tracker.fields.find((f) => f.kind === "text");
			assert(field);
			const itemId = "one";
			const base = {
				trackerId: tracker.id,
				submittedAt: nowIso(),
				expectedRevision: tracker.revision,
			};
			yield* owner.writeTracker({
				payload: {
					...base,
					idempotencyKey: yield* randomUuid,
					change: { id: itemId, revision: 0, kind: "item", name: "Juniper Café" },
				},
			});
			yield* owner.writeTracker({
				payload: {
					...base,
					idempotencyKey: yield* randomUuid,
					change: {
						itemId,
						id: "stop",
						revision: 0,
						kind: "entry",
						occurredAt: nowIso(),
						answers: { [field.id]: "Private visit" },
					},
				},
			});
			yield* button("Edit Weekend trips").click();
			yield* button("Delete app").click();
			const confirm = page.getByRole("alertdialog");
			yield* confirm.getByRole("button", { exact: true, name: "Delete" }).click();
			yield* confirm.waitFor({ state: "hidden" });
			yield* page.getByRole("dialog").waitFor({ state: "hidden" });
			yield* button("Edit Weekend trips").waitFor({ state: "hidden" });
			expect((yield* owner.appDirectory()).apps).toHaveLength(1);
			yield* page.goto(getFrontendUrl() + "/trackers/" + tracker.id);
			yield* button("Export entries").click();
			const saved = yield* page
				.eventStream("download")
				.pipe(Stream.runHead, Effect.forkChild({ startImmediately: true }));
			yield* button("Download").click();
			const local = Option.getOrThrow(yield* Option.getOrThrow(yield* Fiber.join(saved)).path);
			assert(local !== null);
			const contents = yield* (yield* FileSystem.FileSystem).readFileString(local);
			expect(contents).toContain("Juniper Café");
			expect(contents).toContain("Private visit");
			expect((yield* owner.ruleLibrary()).rules).toEqual([]);
		}).pipe(PlaywrightSpawner.withBrowser),
);
