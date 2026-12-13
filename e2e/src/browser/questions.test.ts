import type { TrackerWrite } from "@ryot-io/contract/modules/applications/trackers";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { places } from "~/fixtures/kernel/trackers";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { nowIso } from "~/support/time";

it.live("builds and reruns a saved question on a phone without an assistant", () =>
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
		for (const [id, name, latitude, longitude] of [
			["cafe", "Juniper Café", 48.86, 2.35],
			["bakery", "North Quay Bakery", 55.68, 12.57],
			["lunch", "Via Verde", 41.9, 12.5],
		] as const) {
			yield* write({ id, name, revision: 0, kind: "item" });
			for (const day of id === "cafe" ? ["08", "12"] : ["04"]) {
				yield* write({
					itemId: id,
					revision: 0,
					id: id + day,
					kind: "entry",
					occurredAt: "2026-11-" + day + "T12:00:00.000Z",
					answers: { return: true, pin: { latitude, longitude, kind: "location" } },
				});
			}
		}
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 390, height: 844 } });
		yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/history" });
		yield* page.getByRole("button", { exact: true, name: "Questions" }).click();
		const choose = Effect.fn(function* (name: string, option: string) {
			yield* page.getByRole("combobox", { name }).click();
			yield* page.getByRole("option", { exact: true, name: option }).click();
		});
		yield* choose("Tracker", "Places");
		yield* page.getByRole("radio", { exact: true, name: "Items" }).click();
		yield* choose("Map", "Location");
		yield* page.getByRole("button", { name: "Ask", exact: true }).click();
		const row = page.getByRole("button", { name: "Juniper Café, 2 entries" });
		yield* row.waitFor();
		yield* page.getByRole("button", { name: "Save question" }).click();
		const dialog = page.getByRole("dialog");
		yield* dialog.getByRole("textbox", { name: "Name" }).fill("Places I visited");
		yield* dialog.getByRole("button", { exact: true, name: "Save" }).click();
		const run = page.getByRole("button", { name: "Run Places I visited" });
		yield* run.waitFor();
		yield* page.reload();
		yield* run.click();
		yield* row.click();
		const links = page.getByRole("link", { name: /Juniper Café/ });
		expect(yield* links.count).toBe(2);
		yield* links.first().click();
		yield* page.getByRole("link", { name: "All history" }).waitFor();
	}).pipe(PlaywrightSpawner.withBrowser),
);
