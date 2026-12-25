import { workoutCardsRecipe } from "@ryot-io/fitness-plugin/workout-list-recipes";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect, Schedule } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient, listEventsForEntity } from "~/fixtures/kernel";
import {
	createExerciseEntityFixture,
	createWorkoutTemplateEntityFixture,
	discardDraft,
	draftHeading,
	findFitnessEntitySchema,
	fitnessRecipes,
	openFitnessPage,
	overlay,
	readWorkoutDetails,
	renameDraft,
	saveDraft,
	seedExerciseWorkout,
	submitDraft,
	updateExerciseOverrides,
	weightMetricId,
} from "~/fixtures/plugins/fitness";
import { requirePresent } from "~/support/assertions";
import { openPluginPreferences, pluginFrame, signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";

const WORKOUT_DETAILS = "Workout details";

const startWorkoutFromList = (frame: Playwright.FrameLocator) =>
	frame.locator('button[aria-keyshortcuts="A"]').filter({ hasText: "Start workout" });

const storedDraft = (page: Playwright.Page) =>
	page.evaluate(() =>
		localStorage.getItem(
			Object.keys(localStorage).find((key) => key.includes("fitness-workout-editor-draft")) ?? "",
		),
	);

const swipeBack = (page: Playwright.Page) =>
	Effect.gen(function* () {
		yield* page.getByTestId("edge-gesture").waitFor({ state: "visible" });
		yield* page.use((raw) => raw.mouse.move(8, 400));
		yield* page.use((raw) => raw.mouse.down());
		yield* page.use((raw) => raw.mouse.move(240, 400, { steps: 12 }));
		yield* page.use((raw) => raw.mouse.up());
	});

it.live("dismisses a menu before its workout sheet and preserves the draft on Back", () =>
	Effect.gen(function* () {
		const { email, password } = yield* createAuthenticatedClient();
		const page = yield* (yield* Playwright.Browser).newPage();
		yield* page.setViewportSize({ width: 390, height: 844 });
		yield* signInThroughHostedOAuth(page, email, password);
		const frame = yield* openFitnessPage(page, "/p/ryot/fitness/workouts/new");
		yield* page.waitForURL(`${getFrontendUrl()}/p/ryot/fitness/workout-editor`);
		const detailsTrigger = frame.getByRole("button", {
			exact: false,
			name: "Edit workout details",
		});
		yield* detailsTrigger.click();
		const details = frame.getByRole("dialog", { exact: true, name: WORKOUT_DETAILS });
		yield* details.getByRole("textbox", { exact: true, name: "Name" }).fill("Swipe recovery");
		yield* details.getByRole("button", { exact: true, name: "Done" }).click();
		yield* details.waitFor({ state: "hidden" });
		yield* detailsTrigger.waitForFunction(
			(element) => element.ownerDocument.activeElement === element,
		);
		const workoutActions = frame.getByRole("button", { exact: true, name: "Workout actions" });
		yield* workoutActions.click();
		yield* frame.getByRole("menuitem", { exact: true, name: WORKOUT_DETAILS }).click();
		yield* details.getByRole("button", { exact: true, name: "Close details" }).click();
		yield* details.waitFor({ state: "hidden" });
		yield* workoutActions.waitForFunction(
			(element) => element.ownerDocument.activeElement === element,
		);
		yield* frame.getByRole("button", { exact: true, name: "Add exercises" }).click();
		const picker = overlay(frame, "Add exercises");
		yield* picker.waitFor({ state: "visible" });
		const sort = picker.getByRole("button", { name: "Sort exercises" });
		const menu = frame.getByRole("menu", { name: "Sort exercises" });
		yield* sort.click();
		yield* menu.waitFor({ state: "visible" });
		yield* page.keyboard.press("Escape");
		yield* menu.waitFor({ state: "hidden" });
		yield* picker.waitFor({ state: "visible" });
		yield* sort.waitForFunction((element) => element.ownerDocument.activeElement === element);
		yield* sort.click();
		yield* menu.waitFor({ state: "visible" });
		yield* swipeBack(page);
		yield* menu.waitFor({ state: "hidden" });
		yield* picker.waitFor({ state: "visible" });
		yield* swipeBack(page);
		yield* picker.waitFor({ state: "hidden" });
		yield* frame
			.getByRole("button", { exact: true, name: "Edit workout details, Swipe recovery" })
			.waitFor({ state: "visible" });
		yield* page
			.getByRole("dialog", { exact: true, name: "Navigation" })
			.waitFor({ state: "hidden" });
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("retains a competing historical edit instead of overwriting a newer save", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const name = `Competing edit ${yield* randomUuid}`;
		const { exerciseId } = yield* createExerciseEntityFixture(client);
		const { workoutId } = yield* seedExerciseWorkout(client, {
			name,
			exerciseId,
			endedAt: "2026-10-01T11:00:00.000Z",
			startedAt: "2026-10-01T10:00:00.000Z",
			sets: [{ properties: { reps: 8, weight: 50 }, occurredAt: "2026-10-01T10:10:00.000Z" }],
		});
		const browser = yield* Playwright.Browser;
		const first = yield* browser.newPage();
		const second = yield* browser.newPage();
		for (const [page, editName] of [
			[first, `${name} first`],
			[second, `${name} second`],
		] as const) {
			yield* signInThroughHostedOAuth(page, email, password);
			const frame = yield* openFitnessPage(page, `/e/${workoutId}`);
			yield* frame.getByRole("button", { exact: true, name: "Edit" }).click();
			yield* renameDraft(frame, WORKOUT_DETAILS, editName);
		}
		const firstFrame = pluginFrame(first);
		yield* saveDraft(first, firstFrame, { name: `${name} first`, confirm: "Save workout" });
		const secondFrame = pluginFrame(second);
		yield* submitDraft(secondFrame, { confirm: "Save workout" });
		yield* secondFrame
			.getByText("This workout changed elsewhere", { exact: true })
			.waitFor({ state: "visible" });
		yield* draftHeading(secondFrame, `${name} second`).waitFor({ state: "visible" });
		expect((yield* readWorkoutDetails(client, workoutId)).name).toBe(`${name} first`);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("keeps independently saved zero measurements when the workout is discarded", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const metricId = yield* weightMetricId(client);
		const page = yield* (yield* Playwright.Browser).newPage();
		yield* signInThroughHostedOAuth(page, email, password);
		const frame = yield* openFitnessPage(page, "/p/ryot/fitness/workouts/new");
		yield* frame.getByRole("button", { exact: true, name: "Log measurement" }).click();
		const measurement = frame.getByRole("dialog", { exact: true, name: "Log measurement" });
		yield* measurement.getByLabel("Weight (kg)", { exact: true }).fill("0");
		yield* measurement.getByLabel("Note (optional)").fill("Saved independently");
		yield* measurement.getByRole("button", { exact: true, name: "Save" }).click();
		yield* measurement.waitFor({ state: "hidden" });
		yield* discardDraft(frame);
		yield* page
			.getByRole("region", { name: "Background activity" })
			.getByRole("article", { name: "Fitness: Logged Weight" })
			.getByText("Saved", { exact: true })
			.waitFor({ state: "visible" });
		const readings = yield* listEventsForEntity(client, metricId, undefined, 100);
		expect(readings).toMatchObject([{ properties: { value: 0 } }]);
		yield* page.goto(`${getFrontendUrl()}/v/p/ryot/fitness/all-measurements`);
		yield* frame.getByText("Saved independently", { exact: true }).waitFor({ state: "visible" });
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("retries a committed workout after a lost response and reload without duplicating it", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const name = `Recovery workout ${yield* randomUuid}`;
		const first = `First ${name}`;
		const second = `Second ${name}`;
		for (const exerciseName of [first, second]) {
			const { exerciseId } = yield* createExerciseEntityFixture(client, { name: exerciseName });
			yield* updateExerciseOverrides(client, { exerciseId, overrides: { normalRestTime: 0 } });
		}
		const page = yield* (yield* Playwright.Browser).newPage();
		yield* signInThroughHostedOAuth(page, email, password);
		const frame = yield* openFitnessPage(page, "/v/p/ryot/fitness/all-workouts");
		yield* startWorkoutFromList(frame).click();
		yield* renameDraft(frame, WORKOUT_DETAILS, name);
		yield* frame.getByRole("button", { exact: true, name: "Add exercises" }).click();
		const picker = overlay(frame, "Add exercises");
		for (const exerciseName of [first, second]) {
			yield* picker.getByRole("searchbox", { name: "Search exercises" }).fill(exerciseName);
			yield* picker.getByRole("checkbox", { exact: true, name: exerciseName }).check();
		}
		yield* picker.getByRole("button", { exact: true, name: "Add 2 exercises" }).click();
		yield* picker.waitFor({ state: "hidden" });
		for (const exerciseName of [first, second]) {
			const exercise = frame.getByRole("region", { exact: true, name: exerciseName });
			yield* exercise.getByRole("textbox", { exact: true, name: "Set 1 reps" }).fill("0");
			yield* exercise.getByRole("textbox", { exact: true, name: "Set 1 weight (kg)" }).fill("0");
			yield* exercise.getByRole("button", { exact: true, name: "Complete set 1" }).click();
			expect(yield* exercise.textContent()).toContain("1/1 done");
		}
		yield* frame.getByRole("button", { exact: true, name: "Reorder" }).click();
		const reorder = overlay(frame, "Reorder exercises");
		yield* reorder.evaluate((element) => {
			if (element instanceof HTMLElement) {
				element.style.transitionDuration = "500ms";
			}
		});
		yield* reorder.getByRole("button", { exact: true, name: `Reorder ${second}` }).press("ArrowUp");
		yield* reorder.and(frame.locator("[data-ending-style]")).waitFor({ state: "attached" });
		yield* reorder.waitFor({ state: "detached" });
		yield* page.getByRole("link", { exact: true, name: "Open settings" }).click();
		yield* page.waitForURL((url) => url.pathname === "/settings/preferences");
		yield* page.getByRole("button", { exact: true, name: "Resume workout" }).click();
		yield* draftHeading(frame, name).waitFor({ state: "visible" });
		yield* frame.getByRole("button", { exact: true, name: "Finish" }).click();
		yield* page.use((native) =>
			native.route(
				"**/api/plugins/ryot/fitness/operations/workout-editor-save",
				// @effect-diagnostics-next-line asyncFunction:off -- Playwright owns this network callback.
				async (route) => {
					await route.fetch();
					await route.abort("connectionfailed");
				},
				{ times: 1 },
			),
		);
		yield* frame.getByRole("button", { exact: true, name: "Save workout" }).click();
		yield* frame
			.getByRole("status")
			.getByText("Waiting to save", { exact: true })
			.waitFor({ state: "visible" });
		yield* frame
			.getByRole("button", { exact: true, disabled: true, name: "Details" })
			.waitFor({ state: "visible" });
		const { pluginId } = yield* findFitnessEntitySchema(client, "workout");
		const recipeOptions = {},
			recipeArguments = { search: name },
			recipe = workoutCardsRecipe({ reference: { pluginId, kind: "local" } });
		const committed = (yield* fitnessRecipes.execute(
			client,
			recipe,
			recipeArguments,
			recipeOptions,
		)).items.filter((item) => item.name === name);
		expect(committed).toHaveLength(1);
		yield* page.reload();
		yield* page.waitForURL((url) => url.pathname.startsWith("/e/"));
		yield* draftHeading(frame, name).waitFor({ state: "visible" });
		const workoutId = requirePresent(
			new URL(page.url()).pathname.split("/").at(-1),
			"Expected the saved workout URL",
		);
		const saved = yield* readWorkoutDetails(client, workoutId);
		expect(committed[0]?.entityId).toBe(workoutId);
		expect(
			(yield* fitnessRecipes.execute(client, recipe, recipeArguments, recipeOptions)).items.filter(
				(item) => item.name === name,
			),
		).toHaveLength(1);
		const sets = saved.exercises.items
			.flatMap((exercise) => exercise.sets.items.map((set) => ({ ...set, name: exercise.name })))
			.sort((a, b) => (a.exerciseOrder ?? 0) - (b.exerciseOrder ?? 0));
		expect(sets).toMatchObject([
			{ reps: 0, weight: 0, name: second, exerciseOrder: 0 },
			{ reps: 0, weight: 0, name: first, exerciseOrder: 1 },
		]);
		expect(yield* page.getByRole("button", { exact: true, name: "Resume workout" }).count).toBe(0);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("repeats, recovers, saves and edits a workout through registered Fitness pages", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const name = `Browser workout ${yield* randomUuid}`;
		const { exerciseId } = yield* createExerciseEntityFixture(client, { name: `Bench ${name}` });
		const { workoutId } = yield* seedExerciseWorkout(client, {
			name,
			exerciseId,
			endedAt: "2026-10-01T11:00:00.000Z",
			startedAt: "2026-10-01T10:00:00.000Z",
			sets: [{ properties: { reps: 8, weight: 50 }, occurredAt: "2026-10-01T10:10:00.000Z" }],
		});
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage();
		yield* signInThroughHostedOAuth(page, email, password);
		const frame = yield* openFitnessPage(page, `/e/${workoutId}`);
		yield* frame.getByRole("button", { exact: true, name: "Repeat workout" }).click();
		yield* renameDraft(frame, WORKOUT_DETAILS, `${name} repeated`);
		yield* page.getByRole("link", { exact: true, name: "Workouts" }).click();
		yield* page.waitForURL(`${getFrontendUrl()}/v/p/ryot/fitness/all-workouts`);
		yield* page.getByRole("button", { exact: true, name: "Resume workout" }).click();
		yield* page.waitForURL(`${getFrontendUrl()}/p/ryot/fitness/workout-editor`);
		yield* draftHeading(frame, `${name} repeated`).waitFor({ state: "visible" });
		yield* page.reload();
		yield* draftHeading(frame, `${name} repeated`).waitFor({ state: "visible" });
		yield* frame.getByRole("button", { exact: true, name: "Complete set 1" }).click();
		yield* frame.getByRole("button", { exact: true, name: "Finish" }).click();
		const finish = overlay(frame, "Finish workout?");
		yield* finish.evaluate((element) => {
			if (element instanceof HTMLElement) {
				element.style.transitionDuration = "500ms";
			}
		});
		yield* finish.getByRole("button", { exact: true, name: "Save workout" }).click();
		yield* finish.and(frame.locator("[data-ending-style]")).waitFor({ state: "attached" });
		expect(new URL(page.url()).pathname).toBe("/p/ryot/fitness/workout-editor");
		yield* page.waitForURL((url) => url.pathname.startsWith("/e/"));
		yield* frame
			.getByRole("link", { exact: false, name: `Repeated from ${name}` })
			.waitFor({ state: "visible" });
		yield* frame.getByText("Active time", { exact: true }).waitFor({ state: "visible" });
		yield* frame.getByRole("button", { exact: true, name: "Edit" }).click();
		yield* frame.getByRole("button", { exact: true, name: "Add exercises" }).click();
		const picker = frame.getByRole("dialog", { exact: true, name: "Add exercises" });
		yield* picker.waitFor({ state: "visible" });
		yield* page.goBack();
		yield* picker.waitFor({ state: "hidden" });
		yield* renameDraft(frame, WORKOUT_DETAILS, `${name} abandoned`);
		yield* page.goBack();
		const leave = frame.getByRole("dialog", { exact: true, name: "Save changes?" });
		yield* leave.getByRole("button", { exact: true, name: "Discard changes" }).click();
		yield* page.waitForURL((url) => url.pathname.startsWith("/e/"));
		yield* frame.getByRole("button", { exact: true, name: "Edit" }).click();
		yield* renameDraft(frame, WORKOUT_DETAILS, `${name} edited`);
		const savedId = yield* saveDraft(page, frame, {
			name: `${name} edited`,
			confirm: "Save workout",
		});
		const beforeCorrection = yield* readWorkoutDetails(client, savedId);
		yield* frame.getByRole("button", { exact: true, name: "More workout actions" }).click();
		yield* frame.getByRole("menuitem", { exact: true, name: "Adjust time" }).click();
		const correction = frame.getByRole("dialog", { exact: true, name: "Adjust workout time" });
		yield* correction.getByLabel("End time", { exact: true }).fill("2030-01-01T00:00");
		yield* correction.getByRole("button", { exact: true, name: "Save" }).click();
		yield* correction.waitFor({ state: "hidden" });
		const corrected = yield* readWorkoutDetails(client, savedId);
		expect(corrected.startedAt).toBe(beforeCorrection.startedAt);
		expect(corrected.endedAt).not.toBe(beforeCorrection.endedAt);
		expect(corrected.activeDuration).toBe(beforeCorrection.activeDuration);
		expect(
			corrected.exercises.items.flatMap(({ sets }) =>
				sets.items.map(({ id, confirmedAt }) => ({ id, confirmedAt })),
			),
		).toEqual(
			beforeCorrection.exercises.items.flatMap(({ sets }) =>
				sets.items.map(({ id, confirmedAt }) => ({ id, confirmedAt })),
			),
		);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("keeps a rest timer after reopening a workout from Home without native alerts", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const name = "Upper body";
		const { exerciseId } = yield* createExerciseEntityFixture(client, { name: "Bench press" });
		yield* updateExerciseOverrides(client, { exerciseId, overrides: { normalRestTime: 120 } });
		yield* createWorkoutTemplateEntityFixture(client, { name, exerciseId });
		const page = yield* (yield* Playwright.Browser).newPage({
			viewport: { width: 390, height: 844 },
		});
		yield* signInThroughHostedOAuth(page, email, password, {
			entryPath: "/home",
			manualPermissions: true,
		});
		yield* page.getByRole("button", { exact: true, name: "Dismiss" }).click();
		yield* page.getByRole("button", { exact: true, name: "Allow" }).click();
		const home = page.locator('iframe[title="Home plugin"]').contentFrame();
		yield* home.getByRole("link", { name }).click();
		const frame = pluginFrame(page);
		const deny = page.getByRole("button", { exact: true, name: "Don't allow" });
		yield* page.getByRole("dialog", { name: "Let Fitness use this device?" }).waitFor();
		yield* deny.click();
		const saved = yield* storedDraft(page);
		yield* frame.getByRole("button", { exact: true, name: "Complete set 1" }).click();
		const rest = frame.getByRole("timer", { name: "Rest remaining" });
		yield* rest.waitFor();
		yield* storedDraft(page).pipe(
			Effect.repeat({ until: (value) => value !== saved, schedule: Schedule.spaced("20 millis") }),
		);
		yield* page.reload();
		yield* rest.waitFor();
		yield* frame.getByText("Bench press", { exact: true }).first().waitFor();
		expect(yield* deny.count).toBe(0);
		yield* frame.getByRole("button", { exact: true, name: "Skip rest" }).click();
		yield* rest.waitFor({ state: "hidden" });
		yield* submitDraft(frame, { review: "Finish", confirm: "Save workout" });
		yield* page.waitForURL((url) => url.pathname.startsWith("/e/"));
		yield* draftHeading(frame, name).waitFor();
		yield* openPluginPreferences(page, "Fitness");
		const alerts = page.getByRole("switch", { exact: true, name: "Schedule alerts" });
		yield* alerts.waitFor();
		for (const checked of ["false", "true"]) {
			expect(yield* alerts.getAttribute("aria-checked")).toBe(checked);
			yield* alerts.click();
		}
		expect(yield* alerts.getAttribute("aria-checked")).toBe("false");
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("starts workouts from list Add and templates while guarding another draft", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const name = `Template browser ${yield* randomUuid}`;
		const { workoutTemplateId } = yield* createWorkoutTemplateEntityFixture(client, { name });
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage();
		yield* signInThroughHostedOAuth(page, email, password);
		const frame = yield* openFitnessPage(page, "/v/p/ryot/fitness/all-workouts");
		yield* startWorkoutFromList(frame).click();
		yield* renameDraft(frame, WORKOUT_DETAILS, "Retained new workout");
		yield* page.goto(`${getFrontendUrl()}/e/${workoutTemplateId}`);
		yield* frame.getByRole("button", { exact: true, name: "Start workout" }).click();
		const guard = frame.getByRole("dialog", {
			exact: true,
			name: "You have a workout in progress",
		});
		yield* guard.waitFor({ state: "visible" });
		yield* guard.getByRole("button", { exact: true, name: "Resume workout" }).click();
		yield* draftHeading(frame, "Retained new workout").waitFor({ state: "visible" });
		yield* page.goto(`${getFrontendUrl()}/e/${workoutTemplateId}`);
		yield* frame.getByRole("button", { exact: true, name: "Start workout" }).click();
		yield* guard.getByRole("button", { exact: true, name: "Discard and start" }).click();
		yield* page.waitForURL(`${getFrontendUrl()}/p/ryot/fitness/workout-editor`);
		yield* draftHeading(frame, name).waitFor({ state: "visible" });
		yield* discardDraft(frame);
		yield* page.waitForURL(`${getFrontendUrl()}/e/${workoutTemplateId}`);
		yield* frame.getByRole("button", { exact: false, name: "Edit template" }).click();
		yield* frame.getByText("Planning a template", { exact: true }).waitFor({ state: "visible" });
		expect(yield* frame.getByText("Editing a saved workout", { exact: true }).count).toBe(0);
	}).pipe(PlaywrightSpawner.withBrowser),
);
