import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient, pollUntil } from "~/fixtures/kernel";
import { configureViewingForms } from "~/fixtures/kernel/viewing-forms";
import { insertLibraryMembership, seedGlobalMovieWithCollection } from "~/fixtures/plugins/media";
import { mediaPluginFrame } from "~/fixtures/plugins/media/frame";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";

it.live("records private answers during movie logging and customizes Home independently", () =>
	Effect.gen(function* () {
		const frontendUrl = getFrontendUrl();
		const suffix = yield* randomUuid;
		const movieName = `The Paper Cinema`;
		const { email, client, password } = yield* createAuthenticatedClient();
		const seeded = yield* seedGlobalMovieWithCollection(client, {
			movieName,
			siblingName: `Logger Tracer Sequel ${suffix}`,
			collectionName: `Logger Tracer Collection ${suffix}`,
			movieProperties: { runtime: 101, publishYear: 2010 },
		});
		yield* insertLibraryMembership(client, { mediaEntityId: seeded.movie.id });
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const { key, field, initial } = yield* configureViewingForms(client);
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 390, height: 844 } });
		yield* signInThroughHostedOAuth(page, email, password);
		yield* page.goto(`${frontendUrl}/e/${seeded.movie.id}`);
		const media = mediaPluginFrame(page).contentFrame();
		yield* media
			.getByRole("heading", { level: 1, exact: true, name: movieName })
			.waitFor({ state: "visible", timeout: 150_000 });

		yield* media.getByRole("button", { exact: true, name: "Log activity" }).click();
		const dialog = media.getByRole("dialog", { name: "Log activity" });
		yield* dialog.waitFor({ state: "visible" });
		yield* dialog
			.getByRole("radiogroup", { name: "What happened" })
			.getByRole("radio", { name: "Finished" })
			.waitFor({ state: "visible" });
		yield* dialog.getByRole("radio", { name: "Just now" }).waitFor({ state: "visible" });
		yield* dialog.getByRole("button", { exact: true, name: "Mark as watched" }).click();

		const questions = page.getByRole("dialog", { name: movieName });
		yield* questions.getByRole("radio", { name: "Solo" }).click();
		expect(yield* questions.getByLabel("Watched with").count).toBe(0);
		yield* questions.getByRole("radio", { name: "Default" }).click();
		yield* questions.getByLabel("Watched with").fill("Maya");
		yield* questions.getByRole("button", { exact: true, name: "Save" }).click();
		yield* media
			.getByRole("dialog", { name: "Rate or review" })
			.getByRole("button", { name: "Close review" })
			.click();
		yield* page.getByText(`${movieName} marked as watched.`, { exact: true }).waitFor();
		const viewing = yield* pollUntil(
			"committed viewing",
			apps
				.history({ query: {} })
				.pipe(
					Effect.map(
						({ entries }) =>
							entries.find(
								(row) =>
									row.item?.target.id === seeded.movie.id &&
									row.event?.fields.some((f) => f.id === field.id),
							) ?? null,
					),
				),
		);
		expect(viewing.event?.answers).toEqual({ companion: "Maya" });
		yield* page.goto(`${frontendUrl}/home`);
		yield* page.getByText("More options", { exact: true }).click();
		yield* page.getByRole("button", { name: "Customize Home" }).click();
		const layout = page.getByRole("dialog", { name: "Customize Home" });
		yield* layout.getByRole("radio", { name: "Focused" }).click();
		yield* layout.getByRole("button", { exact: true, name: "Save" }).click();
		yield* layout.waitFor({ state: "hidden" });
		expect((yield* apps.arrangement()).layout?.mode).toBe("focused");
		expect((yield* apps.arrangement()).active).toEqual(initial.active);
		yield* page.goto(`${frontendUrl}/tracker-fields?key=${encodeURIComponent(key)}`);
		yield* page.getByRole("combobox", { name: /Fields for/ }).click();
		yield* page.getByRole("option", { name: /^Completed/ }).click();
		yield* page.getByRole("button", { name: "Customize form" }).click();
		const editor = page.getByRole("dialog", { name: "Customize form" });
		yield* editor.getByRole("button", { name: "Edit Watched with" }).click();
		yield* editor.getByRole("switch", { name: "Required" }).waitFor();
	}).pipe(PlaywrightSpawner.withBrowser),
);
