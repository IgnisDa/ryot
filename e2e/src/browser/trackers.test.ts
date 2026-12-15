import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { diary } from "~/fixtures/kernel/trackers";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";
import { nowIso } from "~/support/time";

it.live("logs from a private tracker on the phone and shows the previous answer on desktop", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const proposal = yield* apps.previewTracker({
			payload: { design: diary, retired: false, expectedRevision: 0 },
		});
		yield* apps.applyTracker({ payload: proposal });
		yield* apps.editForms({
			payload: {
				scope: "entry",
				key: "t:" + diary.id,
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
				expectedRevision: (yield* apps.arrangement()).revision,
				presets: [
					{
						id: "meal",
						name: "Meal",
						rules: [{ when: null, hidden: false, initial: null, required: true, fieldId: "order" }],
					},
				],
			},
		});
		yield* apps.writeTracker({
			payload: {
				trackerId: diary.id,
				expectedRevision: 1,
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
				change: { id: "cafe", revision: 0, kind: "item", name: "Corner Cafe" },
			},
		});
		const browser = yield* Playwright.Browser;
		for (const width of [390, 1280]) {
			const page = yield* browser.newPage({ viewport: { width, height: 844 } });
			yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/trackers/meals" });
			const cafe = page.getByRole("button", { exact: true, name: "Corner Cafe" });
			yield* cafe.waitFor();
			yield* cafe.click();
			const history = page.getByRole("dialog", { name: "Corner Cafe" });
			yield* history.getByRole("button", { name: "Log", exact: true }).click();
			const form = page.getByRole("dialog", { name: "Visit" });
			const order = form.getByRole("textbox", { name: "Order" });
			yield* order.waitFor();
			yield* form.getByRole("radio", { exact: true, name: "Meal" }).click();
			expect(yield* order.inputValue()).toBe("");
			if (width === 1280) {
				yield* form.getByText("Soup", { exact: true }).waitFor();
			}
			const answer = width === 390 ? "Soup" : "Rice";
			yield* order.fill(answer);
			yield* form.getByRole("radio", { exact: true, name: width === 390 ? "No" : "Yes" }).click();
			yield* form.getByRole("button", { name: "Log", exact: true }).click();
			yield* form.waitFor({ state: "detached" });
			yield* history.getByText(answer, { exact: true }).first().waitFor();
			if (width === 390) {
				yield* history.getByRole("button", { name: /Share answers from Corner Cafe/ }).click();
				const sharing = page.getByRole("dialog", { name: "Share answers" });
				yield* sharing.getByRole("radio", { name: "Ryo" }).click();
				yield* sharing.getByRole("checkbox", { name: /^Order/ }).click();
				yield* sharing.getByRole("button", { exact: true, name: "Share" }).click();
				yield* sharing.waitFor({ state: "detached" });
			}
		}
		expect(
			(yield* apps.trackerPage({ query: { trackerId: diary.id } })).entries.map(
				(row) => row.answers,
			),
		).toEqual([
			{ return: true, order: "Rice" },
			{ order: "Soup", return: false },
		]);
		const lookup = yield* browser.newPage({ viewport: { width: 1280, height: 844 } });
		yield* signInThroughHostedOAuth(lookup, email, password, { entryPath: "/home" });
		yield* lookup.getByTestId("desktop-sidebar").getByText("Dining diary").waitFor();
		yield* lookup.keyboard.press("ControlOrMeta+K");
		const search = lookup.getByRole("dialog", { name: "Command center" });
		yield* search.getByRole("combobox", { name: "Search commands" }).fill("Soup");
		const match = search.getByRole("option", { name: /Corner Cafe/ });
		yield* match.waitFor();
		yield* match.click();
		const recorded = lookup.getByRole("textbox", { name: "Order" });
		yield* recorded.waitFor();
		expect(yield* recorded.inputValue()).toBe("Soup");
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("creates a second kind of tracker by hand from the navigation editor", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 900 } });
		yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/home" });
		yield* page.getByRole("button", { exact: true, name: "Edit navigation" }).click();
		yield* page.getByRole("button", { exact: true, name: "New tracker" }).click();
		const create = page.getByRole("link", { name: /Create a tracker/ });
		yield* create.waitFor();
		yield* create.click();
		for (const [name, value] of [
			["Name", "Coffee journal"],
			["Item name", "Bean"],
			["Entry name", "Tasting"],
		] as const) {
			yield* page.getByRole("textbox", { name, exact: true }).fill(value);
		}
		yield* page.getByRole("button", { name: "Add field" }).click();
		yield* page.getByRole("menuitem", { exact: true, name: "Text" }).click();
		yield* page.getByRole("textbox", { exact: true, name: "Field name" }).fill("Notes");
		yield* page.getByRole("button", { name: "Review tracker" }).click();
		yield* page.getByRole("heading", { name: "Review new tracker" }).waitFor();
		yield* page.getByRole("button", { exact: true, name: "Create tracker" }).click();
		yield* page.getByRole("heading", { name: "Coffee journal" }).waitFor();
		expect((yield* client.call((api) => api.applications.trackers()))[0]?.fields[0]?.name).toBe(
			"Notes",
		);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live(
	"automatically retries a visit after the response is lost and undoes creation without losing it",
	() =>
		Effect.gen(function* () {
			const { email, client, password } = yield* createAuthenticatedClient();
			const apps = yield* client.call((c) => Effect.succeed(c.applications));
			const proposal = yield* apps.previewTracker({
				payload: { design: diary, retired: false, expectedRevision: 0 },
			});
			yield* apps.applyTracker({ payload: proposal });
			const browser = yield* Playwright.Browser;
			const page = yield* browser.newPage({ viewport: { width: 390, height: 844 } });
			yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/trackers/meals" });
			yield* page.goto(getFrontendUrl() + "/p/fixture/missing");
			yield* page.getByText("Your entries are still available.").waitFor();
			yield* page.getByRole("link", { exact: true, name: "Backups" }).waitFor();
			yield* page.getByRole("link", { exact: true, name: "Trackers" }).click();
			yield* page
				.getByRole("link", { name: /Dining diary/ })
				.first()
				.click();
			yield* page.getByRole("link", { exact: true, name: "Edit" }).waitFor();
			yield* page.getByRole("button", { name: "Log", exact: true }).click();
			const form = page.getByRole("dialog", { name: "Visit" });
			yield* form.getByRole("searchbox", { name: "Restaurant" }).fill("Corner Cafe");
			yield* form.getByRole("button", { name: "Add “Corner Cafe”" }).click();
			yield* form.getByRole("textbox", { name: "Order" }).fill("Lemon tart");
			let sent = 0;
			yield* page.use((native) =>
				native.route(
					"**/api/application/trackers/write",
					// oxlint-disable-next-line effecttsgo/async-function -- Playwright owns this network callback.
					async (route) => {
						sent += 1;
						if (sent === 2) {
							await route.fetch();
							await route.abort("connectionfailed");
							return;
						}
						await route.continue();
					},
				),
			);
			yield* form.getByRole("button", { name: "Log", exact: true }).click();
			yield* form.getByRole("button", { name: "Try again" }).waitFor();
			const [retry] = yield* page.use((native) =>
				Promise.all([native.waitForResponse("**/api/application/trackers/write"), native.reload()]),
			);
			expect(retry.ok()).toBe(true);
			expect(sent).toBe(3);
			const query = { trackerId: diary.id };
			const saved = yield* apps.trackerPage({ query });
			expect(saved.items).toHaveLength(1);
			expect(saved.entries).toHaveLength(1);
			yield* page.getByRole("radio", { name: "History" }).click();
			yield* page.getByRole("button", { name: /Edit Corner Cafe,/ }).click();
			yield* form.getByRole("button", { exact: true, name: "Delete" }).click();
			const alert = page.getByRole("alertdialog", { name: "Delete this entry?" });
			yield* alert.waitFor();
			yield* alert.getByRole("button", { name: "Cancel" }).click();
			yield* page.reload();
			yield* page.getByRole("link", { exact: true, name: "Edit" }).click();
			yield* page.getByRole("button", { exact: true, name: "Manage" }).click();
			yield* page.getByRole("radio", { name: "Ryo" }).click();
			yield* page.getByRole("button", { name: "Give access" }).click();
			yield* page.getByRole("dialog").waitFor({ state: "hidden" });
			const desktop = yield* browser.newPage({ viewport: { width: 1280, height: 900 } });
			yield* signInThroughHostedOAuth(desktop, email, password, { entryPath: "/home" });
			yield* desktop.getByRole("button", { name: /Undo latest change/ }).click();
			const undo = desktop.getByRole("alertdialog");
			yield* undo.waitFor();
			yield* undo.getByRole("button", { exact: true, name: "Undo" }).click();
			yield* desktop.getByText("Undid your latest change.").waitFor();
			const restored = yield* apps.trackerPage({ query });
			expect(restored.definition.retired).toBe(true);
			expect(restored.entries).toEqual(saved.entries);
			expect((yield* apps.designAccess({ query })).grant).toBeNull();
		}).pipe(PlaywrightSpawner.withBrowser),
);
