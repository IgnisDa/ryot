import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { journalImage, places } from "~/fixtures/kernel/trackers";
import { chooseFile, signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";

it.live(
	"logs an order and photo with manual coordinates and finds the previous order on a phone",
	() =>
		Effect.gen(function* () {
			const { email, client, password } = yield* createAuthenticatedClient();
			const apps = yield* client.call((c) => Effect.succeed(c.applications));
			yield* apps.applyTracker({
				payload: yield* apps.previewTracker({
					payload: { design: places, retired: false, expectedRevision: 0 },
				}),
			});
			const browser = yield* Playwright.Browser;
			const page = yield* browser.newPage({ viewport: { width: 390, height: 844 } });
			yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/trackers/places" });
			yield* page.getByRole("button", { name: "Log", exact: true }).click();
			const form = page.getByRole("dialog", { name: "Visit" });
			yield* form.getByRole("searchbox", { name: "Place" }).fill("Juniper");
			yield* form.getByRole("button", { name: "Add “Juniper”" }).click();
			yield* form.getByRole("button", { name: "Add row" }).click();
			yield* form.getByRole("textbox", { name: "Name of row 1" }).fill("Lemon tart");
			yield* form
				.getByRole("group", { name: "Rating for Lemon tart" })
				.getByRole("button", { name: "5 of 5" })
				.click();
			yield* form.getByRole("textbox", { name: "Latitude" }).fill("59.329");
			yield* form.getByRole("textbox", { name: "Longitude" }).fill("18.069");
			yield* chooseFile(page, form.getByRole("button", { name: "Add photo" }), {
				name: "tart.jpg",
				mimeType: "image/jpeg",
				buffer: Buffer.from(journalImage, "base64"),
			});
			yield* form.getByRole("img", { name: "Photo 1 of 1" }).waitFor();
			yield* form.getByRole("button", { name: "Log", exact: true }).click();
			yield* form.waitFor({ state: "hidden" });
			const query = { trackerId: places.id };
			const saved = yield* apps.trackerPage({ query });
			expect(saved.entries[0]?.answers["pin"]).toEqual({
				kind: "location",
				latitude: 59.329,
				longitude: 18.069,
			});
			expect(saved.entries[0]?.answers["images"]).toMatchObject({ kind: "photos" });
			yield* page.getByRole("button", { exact: true, name: "Juniper" }).click();
			const panel = page.getByRole("dialog", { name: "Juniper" });
			yield* panel.getByRole("button", { name: "Log", exact: true }).click();
			yield* form
				.getByText(/Lemon tart/)
				.first()
				.waitFor();
			expect(yield* form.getByRole("textbox", { name: "Name of row 1" }).count).toBe(0);
			yield* form.getByRole("button", { exact: true, name: "Cancel" }).click();
			yield* page.reload();
			yield* page.getByRole("radio", { name: "History" }).click();
			yield* page.getByRole("button", { name: /Edit Juniper,/ }).waitFor();
			yield* page.getByRole("button", { name: "Photo 1 of 1" }).first().click();
			yield* page.getByRole("button", { name: "Save a copy" }).waitFor();
		}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("builds Places on a phone without a plugin or developer tools", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 390, height: 844 } });
		yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/trackers/new" });
		for (const [name, value] of [
			["Name", "Places"],
			["Item name", "Place"],
			["Entry name", "Visit"],
		] as const) {
			yield* page.getByRole("textbox", { name, exact: true }).fill(value);
		}
		for (const [kind, field] of [
			["Rated list", "Dishes"],
			["Yes or no", "Visit again"],
			["Location", "Location"],
			["Photos", "Photos"],
			["Text", "Notes"],
		] as const) {
			yield* page.getByRole("button", { name: "Add field" }).click();
			yield* page.getByRole("menuitem", { name: kind, exact: true }).click();
			yield* page.getByRole("textbox", { exact: true, name: "Field name" }).last().fill(field);
		}
		yield* page.getByRole("switch", { name: /^Map/ }).click();
		for (const [name, value] of [
			[/^Filter/, "Visit again"],
			[/^Show previous answer/, "Dishes"],
		] as const) {
			yield* page.getByRole("combobox", { name }).click();
			yield* page.getByRole("option", { name: value, exact: true }).click();
		}
		yield* page.getByRole("button", { name: "Review tracker" }).click();
		yield* page.getByRole("heading", { name: "Review new tracker" }).waitFor();
		yield* page.getByRole("button", { exact: true, name: "Create tracker" }).click();
		yield* page.getByRole("heading", { exact: true, name: "Places" }).waitFor();
		const [design] = yield* client.call((api) => api.applications.trackers());
		expect(design?.map).toBe(true);
		expect(design?.fields.map((f) => f.kind)).toEqual(places.fields.map((f) => f.kind));
		expect(design?.revisitFieldId).toBe(design?.fields[1]?.id);
		expect(design?.hintFieldId).toBe(design?.fields[0]?.id);
	}).pipe(PlaywrightSpawner.withBrowser),
);
