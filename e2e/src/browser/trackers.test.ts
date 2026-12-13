import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { diary } from "~/fixtures/kernel/trackers";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { nowIso } from "~/support/time";

it.live("logs from a private tracker on the phone and shows the previous answer on desktop", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const proposal = yield* apps.previewTracker({
			payload: { design: diary, retired: false, expectedRevision: 0 },
		});
		yield* apps.applyTracker({ payload: proposal });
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
		}
		expect(
			(yield* apps.trackerPage({ query: { trackerId: diary.id } })).entries.map(
				(row) => row.answers,
			),
		).toEqual([
			{ return: true, order: "Rice" },
			{ order: "Soup", return: false },
		]);
	}).pipe(PlaywrightSpawner.withBrowser),
);
