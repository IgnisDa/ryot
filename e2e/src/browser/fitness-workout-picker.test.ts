import { PLUGIN_PACKAGE_ID } from "@ryot-io/fitness-plugin/shared/plugin-identity";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import {
	createAuthenticatedClient,
	fakeProviderDetailsResult,
	fakeProviderSearchResult,
	shippedPluginTestProviders,
} from "~/fixtures/kernel";
import { createExerciseEntityFixture } from "~/fixtures/plugins/fitness";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";
import { runFileOnIsolatedServer } from "~/support/isolated-harness";

runFileOnIsolatedServer("Fitness Workout Picker Browser");

it.live(
	"returns provider additions to the picker without applying them until selection is accepted",
	() =>
		Effect.gen(function* () {
			const { email, client, password } = yield* createAuthenticatedClient();
			const suffix = yield* randomUuid;
			const libraryName = `Library exercise ${suffix}`;
			const addedName = `Provider exercise ${suffix}`;
			const providerName = `Offline exercises ${suffix}`;
			const providers = yield* shippedPluginTestProviders(PLUGIN_PACKAGE_ID);
			yield* providers.attachProvider({
				name: providerName,
				rootEntitySchemaSlug: "exercise",
				search: fakeProviderSearchResult([{ title: addedName, externalId: suffix }]),
				details: fakeProviderDetailsResult({
					name: addedName,
					properties: { images: [], instructions: [], kind: "reps_and_weight" },
				}),
			});
			yield* createExerciseEntityFixture(client, { name: libraryName });
			const page = yield* (yield* Playwright.Browser).newPage();
			yield* signInThroughHostedOAuth(page, email, password);
			yield* page.goto(`${getFrontendUrl()}/p/ryot/fitness/workouts/new`);
			const frame = page.locator("iframe:visible").contentFrame();
			yield* frame.getByRole("button", { exact: true, name: "Add exercises" }).click();
			const picker = frame.getByRole("dialog", { exact: true, name: "Add exercises" });
			yield* picker.getByRole("checkbox", { exact: true, name: libraryName }).check();
			yield* picker.getByRole("button", { exact: true, name: "Search online" }).click();
			const provider = page.getByRole("dialog", { exact: true, name: "Add to library" });
			yield* provider.getByRole("button", { exact: true, name: "Close" }).click();
			expect(
				yield* picker.getByRole("checkbox", { exact: true, name: libraryName }).isChecked(),
			).toBe(true);
			yield* picker.getByRole("button", { exact: true, name: "Search online" }).click();
			yield* provider.getByRole("combobox", { name: /^Search source:/ }).click();
			yield* page.getByRole("option", { exact: true, name: providerName }).click();
			yield* provider.getByLabel("Search sources", { exact: true }).fill(addedName);
			yield* provider.getByRole("button", { exact: false, name: `Add ${addedName}` }).click();
			yield* picker
				.getByRole("button", { exact: true, name: "Add 2 exercises" })
				.waitFor({ state: "visible" });
			expect(
				yield* picker.getByRole("checkbox", { exact: true, name: addedName }).isChecked(),
			).toBe(true);
			yield* picker.getByRole("button", { exact: true, name: "Cancel exercise selection" }).click();
			expect(yield* frame.getByRole("region", { exact: true, name: addedName }).count).toBe(0);
			yield* frame.getByRole("button", { exact: true, name: "Add exercises" }).click();
			yield* picker.getByRole("checkbox", { exact: true, name: addedName }).check();
			yield* picker.getByRole("button", { exact: true, name: "Add 1 exercise" }).click();
			yield* frame
				.getByRole("region", { exact: true, name: addedName })
				.waitFor({ state: "visible" });
			expect(yield* frame.getByRole("region", { exact: true, name: libraryName }).count).toBe(0);
		}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("opens the exercise editor named after the provider query from Create manually", () =>
	Effect.gen(function* () {
		const { email, password } = yield* createAuthenticatedClient();
		const customName = `Custom exercise ${yield* randomUuid}`;
		const page = yield* (yield* Playwright.Browser).newPage();
		yield* signInThroughHostedOAuth(page, email, password);
		yield* page.goto(`${getFrontendUrl()}/p/ryot/fitness/workouts/new`);
		const frame = page.locator("iframe:visible").contentFrame();
		yield* frame.getByRole("button", { exact: true, name: "Add exercises" }).click();
		const picker = frame.getByRole("dialog", { exact: true, name: "Add exercises" });
		yield* picker.getByRole("button", { exact: true, name: "Search online" }).click();
		const provider = page.getByRole("dialog", { exact: true, name: "Add to library" });
		yield* provider.getByLabel("Search sources", { exact: true }).fill(customName);
		yield* provider.getByRole("button", { exact: true, name: "Create manually" }).click();
		const name = frame.getByLabel("Name", { exact: true });
		yield* name.waitFor({ state: "visible" });
		expect(yield* name.inputValue()).toBe(customName);
	}).pipe(PlaywrightSpawner.withBrowser),
);
