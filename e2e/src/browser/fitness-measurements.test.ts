import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import {
	createAuthenticatedClient,
	findBuiltinSavedView,
	savedViewRecordPath,
} from "~/fixtures/kernel";
import {
	createMeasurementMetric,
	findFitnessEntitySchema,
	fitnessFixtureInstallation,
	readMeasurementLogReadings,
} from "~/fixtures/plugins/fitness";
import { requirePresent } from "~/support/assertions";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";
import { nowIso } from "~/support/time";

it.live(
	"logs readings from the Measurements page and refreshes summaries, trends, and the log",
	() =>
		Effect.gen(function* () {
			const { email, client, password } = yield* createAuthenticatedClient();
			yield* createMeasurementMetric(client, { name: "Weight" });
			yield* createMeasurementMetric(client, { name: "Waist" });
			const view = yield* findBuiltinSavedView(client, {
				kind: "plugin",
				slug: "all-measurements",
				pluginId: (yield* fitnessFixtureInstallation(client.target)).id,
			});
			const browser = yield* Playwright.Browser;
			const page = yield* browser.newPage();
			yield* signInThroughHostedOAuth(page, email, password);
			yield* page.goto(`${getFrontendUrl()}${savedViewRecordPath(view)}`);
			const frame = page.locator("iframe").contentFrame();
			yield* frame.getByRole("heading", { level: 1, name: "Measurements" }).waitFor();
			yield* frame.getByRole("button", { exact: true, name: "Log measurement" }).click();
			const dialog = frame.getByRole("dialog", { name: "Log measurement" });
			const fillReading = Effect.gen(function* () {
				yield* dialog.getByLabel("Weight (kg)", { exact: true }).fill("0");
				yield* dialog.getByLabel("Waist (cm)", { exact: true }).fill("80.5");
				yield* dialog.getByLabel("Comment (optional)").fill("Morning browser entry");
			});
			yield* fillReading;
			yield* dialog.getByRole("button", { exact: true, name: "Cancel" }).click();
			yield* frame.getByRole("button", { exact: true, name: "Log measurement" }).click();
			yield* fillReading;
			yield* dialog.getByRole("button", { exact: true, name: "Save" }).click();
			yield* dialog.waitFor({ state: "hidden" });
			const metrics = frame.getByRole("region", { exact: true, name: "All metrics" });
			yield* metrics.getByRole("cell", { exact: true, name: "0 kg" }).waitFor();
			yield* metrics.getByRole("cell", { exact: true, name: "80.5 cm" }).waitFor();
			yield* frame
				.getByRole("region", { exact: true, name: "Metric chart" })
				.getByText("The line is smoothed. Dots and the band show averages.")
				.waitFor();
			yield* frame
				.getByRole("region", { exact: true, name: "Readings" })
				.getByText("Morning browser entry", { exact: true })
				.waitFor();
			yield* page.reload();
			yield* frame
				.getByRole("region", { exact: true, name: "Readings" })
				.getByText("Morning browser entry", { exact: true })
				.waitFor();
			expect(yield* frame.getByRole("button", { name: /^Edit measurement from/ }).count).toBe(1);
		}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("logs a single value from Home on a phone after the response is lost", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		yield* createMeasurementMetric(client, { name: "Weight" });
		yield* createMeasurementMetric(client, { name: "Waist" });
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const initial = yield* apps.arrangement();
		const { key } = requirePresent(
			initial.catalog.find((row) => row.slug === "all-measurements"),
			"Measurements",
		);
		const { scope } = requirePresent(
			(yield* apps.trackerFields({ query: { key } })).find((row) =>
				row.scope.endsWith(":measurement-reading"),
			),
			"reading",
		);
		const field = {
			options: [],
			id: "context",
			maximum: null,
			retired: false,
			kind: "boolean",
			name: "Before breakfast",
		} as const;
		yield* apps.updateTrackerFields({ payload: { key, scope, revision: 0, fields: [field] } });
		const rule = { when: null, hidden: false, required: true, initial: false, fieldId: field.id };
		yield* apps.editForms({
			payload: {
				key,
				scope,
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
				expectedRevision: initial.revision,
				presets: [{ id: "evening", rules: [rule], name: "Evening" }],
			},
		});
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 390, height: 844 } });
		yield* signInThroughHostedOAuth(page, email, password);
		yield* page.goto(`${getFrontendUrl()}/home`);
		yield* page.getByRole("button", { name: "Record in Measurements" }).click();
		yield* page.getByRole("radio", { name: /Weight/ }).click();
		yield* page.getByRole("dialog").getByRole("button", { name: "Log", exact: true }).click();
		yield* page.getByRole("dialog").getByLabel("Weight", { exact: true }).waitFor();
		yield* page.getByRole("dialog").getByRole("button", { exact: true, name: "Cancel" }).click();
		yield* page.getByText("More options", { exact: true }).click();
		yield* page.getByRole("button", { exact: true, name: "Add shortcut" }).click();
		yield* page.getByRole("radio", { name: /Weight/ }).click();
		yield* page.getByRole("radio", { name: "Evening" }).click();
		yield* page.getByRole("button", { exact: true, name: "Add to Home" }).click();
		const shortcut = page.getByRole("button", { name: /^Weight/ });
		yield* shortcut.waitFor();
		yield* shortcut.click();
		const sheet = page.getByRole("dialog");
		yield* sheet.getByLabel("Weight", { exact: true }).fill("72.4");
		yield* page.reload();
		yield* shortcut.click();
		expect(yield* sheet.getByLabel("Weight", { exact: true }).inputValue()).toBe("72.4");
		yield* page.use((native) =>
			native.route(
				"**/api/application/actions",
				// oxlint-disable-next-line effecttsgo/async-function -- Playwright owns this network callback.
				async (route) => {
					await route.fetch();
					await route.abort("connectionfailed");
				},
				{ times: 1 },
			),
		);
		yield* sheet.getByRole("button", { exact: true, name: "Save" }).click();
		yield* sheet.getByRole("button", { exact: true, name: "Try again" }).waitFor();
		yield* page.reload();
		yield* page.getByRole("button", { exact: true, name: "Try again" }).click();
		yield* page.getByText("Saved 72.4 kg", { exact: true }).waitFor();
		const { pluginId } = yield* findFitnessEntitySchema(client, "measurement-metric");
		const { items } = yield* readMeasurementLogReadings(client, {
			reference: { pluginId, kind: "local" },
		});
		expect(items).toHaveLength(1);
		expect(items[0]?.value).toBe(72.4);
		const history = yield* apps.history({ query: {} });
		expect(
			history.entries.find((row) => row.event?.target.id === items[0]?.id)?.event?.answers,
		).toEqual({ context: false });
	}).pipe(PlaywrightSpawner.withBrowser),
);
