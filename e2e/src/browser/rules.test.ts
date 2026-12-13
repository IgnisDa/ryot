import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { seedWeeks } from "~/fixtures/kernel/weekly-history";
import { requirePresent } from "~/support/assertions";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";

it.live("reviews real history before scheduling and pausing a goal on a phone", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		yield* seedWeeks(client);
		const apps = yield* client.call((c) => Effect.succeed(c.applications));
		const source = requirePresent(
			(yield* apps.questionLibrary()).sources.find((s) => s.role === "session"),
			"Expected workouts",
		);
		yield* apps.editQuestions({
			payload: {
				revision: 0,
				change: {
					kind: "save",
					saved: {
						id: "sessions",
						name: "Completed workouts",
						question: { group: "entry", source: source.key },
					},
				},
			},
		});
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 390, height: 844 } });
		yield* signInThroughHostedOAuth(page, email, password, { entryPath: "/rules" });
		const button = (name: string) => page.getByRole("button", { name, exact: true });
		yield* button("New rule").first().click();
		const editor = page.getByRole("dialog", { name: "New rule" });
		yield* editor.getByLabel("Name", { exact: true }).fill("Five workouts");
		yield* editor.getByRole("combobox", { name: "Question" }).click();
		yield* page.getByRole("option", { name: "Completed workouts" }).click();
		yield* editor.getByLabel("Results", { exact: true }).fill("5");
		yield* editor.getByLabel("Check at", { exact: true }).fill("2030-01-01T09:00");
		yield* button("Preview").click();
		yield* editor.getByText("If checked now", { exact: true }).first().scrollIntoViewIfNeeded();
		expect((yield* apps.ruleLibrary()).rules).toEqual([]);
		yield* button("Turn on").click();
		yield* button("Details for Five workouts").click();
		yield* button("Pause").click();
		yield* page.getByText("Paused", { exact: true }).waitFor();
		expect((yield* apps.ruleLibrary()).rules[0]?.state).toBe("paused");
	}).pipe(PlaywrightSpawner.withBrowser),
);
