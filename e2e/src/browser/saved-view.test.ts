import { savedViewPath } from "@ryot-io/contract/modules/plugins/navigation";
import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import {
	buildAuthoredEntityBrowserSettings,
	buildPluginEntityBrowserSavedView,
	buildPluginSavedViewDataSources,
	createAuthenticatedClient,
	createEntity,
	createRelationship,
	fakeProviderDetailsResult,
	fakeProviderSearchResult,
	fakeProviderTranslations,
	getEntity,
	type InstalledTestProvider,
	installTestProvider,
	makeEntitySchemaSlug,
	pollUntil,
	seedEntity,
	setUserContentLanguage,
	uninstallTestProvider,
} from "~/fixtures/kernel";
import { manifestText } from "~/fixtures/kernel/manifest-text";
import {
	createExerciseEntityFixture,
	findFitnessEntitySchema,
	findFitnessRelationshipSchema,
} from "~/fixtures/plugins/fitness";
import { signInThroughHostedOAuth, waitForSearchParam } from "~/support/browser";
import { afterAll, beforeAll, expect, it, runPromise } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";
import { runFileOnIsolatedServer } from "~/support/isolated-harness";

runFileOnIsolatedServer("Saved View Browser");

const SUITE_ID = crypto.randomUUID();
const VIEW_NAME = `Browser View ${SUITE_ID}`;
const PROVIDER_NAME = "Saved View Fake Provider";
const PLUGIN_SLUG = `saved-view-add-${SUITE_ID}`;
const IMPORTED_NAME = `Saved View Imported ${SUITE_ID}`;
const FIRST_EXTERNAL_ID = `saved-view-add-first-${SUITE_ID}`;
const FIRST_RESULT_TITLE = `Saved View Result One ${SUITE_ID}`;
const ENTITY_SCHEMA_SLUG = `saved-view-add-record-${SUITE_ID}`;
const LIBRARY_SCHEMA_SLUG = `saved-view-add-library-${SUITE_ID}`;
const SECOND_EXTERNAL_ID = `saved-view-add-second-${SUITE_ID}`;
const SECOND_RESULT_TITLE = `Saved View Result Two ${SUITE_ID}`;

const IMPORT_TIMEOUT = 150_000;
const MODAL_LABEL = "Add to library";
const PROVIDER_SLUG = `${ENTITY_SCHEMA_SLUG}.saved-view-add`;
let email: string;
let password: string;
let viewUrl: string;
let provider: InstalledTestProvider;

const modalSearch = (page: Playwright.Page) =>
	dialog(page).getByLabel("Search sources", { exact: true });
const dialog = (page: Playwright.Page) => page.getByRole("dialog", { name: MODAL_LABEL });
const runtimeOf = (page: Playwright.Page) => page.locator("iframe").contentFrame();
const fab = (runtime: Playwright.FrameLocator) =>
	runtime.getByRole("button", { name: "Add", exact: true }).filter({ hasNotText: "Add" });
const headerAdd = (runtime: Playwright.FrameLocator) =>
	runtime.getByRole("button", { name: "Add", exact: true }).filter({ hasText: "Add" });
const pageSearch = (runtime: Playwright.FrameLocator) =>
	runtime.getByRole("searchbox", { name: `Search ${VIEW_NAME}` });
const closeModal = (page: Playwright.Page) =>
	dialog(page).getByRole("button", { name: /^(Close|Cancel)$/ });

const isFocused = (locator: Playwright.Locator) =>
	locator.evaluate((element) => element === element.ownerDocument.activeElement);

const waitForFocus = (locator: Playwright.Locator, focused: boolean) =>
	locator.waitForFunction(
		(element, expected: boolean) => (element === element.ownerDocument.activeElement) === expected,
		focused,
	);

const waitForInputValue = (locator: Playwright.Locator, value: string) =>
	locator.waitForFunction(
		(element, expected: string) => Reflect.get(element, "value") === expected,
		value,
	);

const waitForAddParam = (page: Playwright.Page, present: boolean) =>
	page.waitForURL((url) => url.searchParams.has("add") === present);

const openedDialog = (page: Playwright.Page) =>
	Effect.gen(function* () {
		yield* dialog(page).waitFor({ state: "visible" });
		yield* waitForAddParam(page, true);
	});

const closedDialog = (page: Playwright.Page) =>
	Effect.gen(function* () {
		yield* closeModal(page).click();
		yield* dialog(page).waitFor({ state: "hidden" });
		yield* waitForAddParam(page, false);
	});

const openSavedView = (page: Playwright.Page) =>
	Effect.gen(function* () {
		yield* signInThroughHostedOAuth(page, email, password);
		yield* page.goto(viewUrl);
		const runtime = runtimeOf(page);
		yield* runtime.getByRole("heading", { level: 1, name: VIEW_NAME }).waitFor();
		return runtime;
	});

beforeAll(() =>
	runPromise(
		Effect.gen(function* () {
			const user = yield* createAuthenticatedClient();
			email = user.email;
			password = user.password;
			const client = user.client;
			provider = yield* installTestProvider({
				client,
				name: PROVIDER_NAME,
				slug: PROVIDER_SLUG,
				detailsDelayMs: 1_500,
				pluginSlug: PLUGIN_SLUG,
				rootEntitySchemaSlug: ENTITY_SCHEMA_SLUG,
				searchOptionsSchema: {
					fields: {
						region: { type: "string", description: "Search region", label: manifestText("Region") },
					},
				},
				details: fakeProviderDetailsResult({
					name: IMPORTED_NAME,
					properties: { description: "Imported by the saved-view browser fixture." },
				}),
				search: fakeProviderSearchResult([
					{ title: FIRST_RESULT_TITLE, externalId: FIRST_EXTERNAL_ID },
					{ title: SECOND_RESULT_TITLE, externalId: SECOND_EXTERNAL_ID },
				]),
				savedViews: [
					buildPluginEntityBrowserSavedView({
						slug: "items",
						name: VIEW_NAME,
						schemas: [{ owner: { kind: "self" }, slug: makeEntitySchemaSlug(ENTITY_SCHEMA_SLUG) }],
						settings: {
							pageSize: 10,
							tableColumns: null,
							defaultLayout: "grid",
							sourceName: "entities",
							layouts: ["grid", "list"],
							controls: { search: "search" },
							summary: { image: null, subtitle: null },
						},
					}),
				],
				entitySchemas: [
					{
						icon: "file",
						eventSchemas: [],
						slug: ENTITY_SCHEMA_SLUG,
						name: manifestText("Saved View Add Record"),
						library: {
							entryEvent: null,
							librarySchemaSlug: LIBRARY_SCHEMA_SLUG,
							relationshipSlug: `in-${LIBRARY_SCHEMA_SLUG}`,
						},
						propertiesSchema: {
							fields: {
								description: {
									type: "string",
									label: manifestText("Description"),
									description: "Saved view add record description",
								},
							},
						},
					},
				],
			});
			viewUrl = `${getFrontendUrl()}${savedViewPath({
				slug: "items",
				kind: "plugin",
				packageId: provider.manifest.metadata.packageId,
			})}`;
		}),
	),
);

afterAll(() => runPromise(uninstallTestProvider(provider)));

it.live("automatically populates and translates entities rendered by a saved view", () =>
	Effect.gen(function* () {
		const id = yield* randomUuid;
		const schemaSlug = `browser-interest-${id}`;
		const translatedName = `Registro traducido ${id}`;
		const installer = yield* createAuthenticatedClient();
		const offlineProvider = yield* installTestProvider({
			scope: "system",
			client: installer.client,
			rootEntitySchemaSlug: schemaSlug,
			information: { source: "e2e", canonicalLanguage: "en" },
			translations: fakeProviderTranslations({ es: { properties: {}, name: translatedName } }),
			details: fakeProviderDetailsResult({
				name: `Populated record ${id}`,
				properties: { publishYear: 2042 },
			}),
			entitySchemas: [
				{
					icon: "file",
					eventSchemas: [],
					slug: schemaSlug,
					name: manifestText("Browser Interest Record"),
					propertiesSchema: {
						fields: {
							publishYear: {
								type: "integer",
								label: manifestText("Year"),
								description: "Publication year",
							},
						},
					},
				},
			],
			savedViews: [
				{
					icon: "star",
					sortOrder: 0,
					slug: "interest-view",
					name: manifestText(`Interest View ${id}`),
					renderer: { kind: "kernel", name: "entity-browser" },
					settings: buildAuthoredEntityBrowserSettings(schemaSlug, { kind: "self" }),
					dataSources: buildPluginSavedViewDataSources([schemaSlug], { kind: "self" }),
				},
			],
		});
		yield* Effect.addFinalizer(() => uninstallTestProvider(offlineProvider));
		const user = yield* createAuthenticatedClient();
		const client = user.client;
		yield* setUserContentLanguage(client, "es");
		const entity = yield* seedEntity({
			userId: null,
			properties: {},
			externalId: id,
			name: `Partial record ${id}`,
			providerId: offlineProvider.providerId,
			entitySchema: {
				slug: makeEntitySchemaSlug(schemaSlug),
				owner: definitionOwner(offlineProvider.pluginId),
			},
		});
		expect((yield* getEntity(client, entity.id)).populationStatus).toEqual({
			state: "idle",
			availability: "missing",
		});
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ locale: "en-US" });
		yield* signInThroughHostedOAuth(page, user.email, user.password);
		yield* page.goto(
			`${getFrontendUrl()}${savedViewPath({
				kind: "plugin",
				slug: "interest-view",
				packageId: offlineProvider.manifest.metadata.packageId,
			})}`,
		);
		const runtime = page.locator("iframe").contentFrame();
		yield* runtime.getByRole("heading", { level: 1, name: `Interest View ${id}` }).waitFor();
		yield* pollUntil(
			"saved-view entity population and translation",
			getEntity(client, entity.id).pipe(
				Effect.map((current) =>
					current.populationStatus.availability === "complete" &&
					current.translationStatus.availability === "complete"
						? current
						: null,
				),
			),
		);
		yield* runtime
			.getByText(translatedName, { exact: true })
			.waitFor({ state: "visible", timeout: IMPORT_TIMEOUT });
		yield* runtime.getByRole("radio", { name: "Table view" }).click();
		yield* runtime
			.getByText(translatedName, { exact: true })
			.waitFor({ state: "visible", timeout: IMPORT_TIMEOUT });
		yield* runtime.getByText("2,042", { exact: true }).waitFor({ state: "visible" });
		expect((yield* getEntity(client, entity.id)).name).toBe(translatedName);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("keeps source data visible when the provider has no translation", () =>
	Effect.gen(function* () {
		const id = yield* randomUuid;
		const schemaSlug = `browser-translating-${id}`;
		const sourceName = `Untranslated record ${id}`;
		const installer = yield* createAuthenticatedClient();
		const untranslatedProvider = yield* installTestProvider({
			scope: "system",
			client: installer.client,
			rootEntitySchemaSlug: schemaSlug,
			information: { source: "e2e", canonicalLanguage: "en" },
			details: fakeProviderDetailsResult({ name: sourceName, properties: { publishYear: 2043 } }),
			entitySchemas: [
				{
					icon: "file",
					eventSchemas: [],
					slug: schemaSlug,
					name: manifestText("Browser Translating Record"),
					propertiesSchema: {
						fields: {
							publishYear: {
								type: "integer",
								label: manifestText("Year"),
								description: "Publication year",
							},
						},
					},
				},
			],
			savedViews: [
				{
					icon: "star",
					sortOrder: 0,
					slug: "translating-view",
					name: manifestText(`Translating View ${id}`),
					renderer: { kind: "kernel", name: "entity-browser" },
					settings: buildAuthoredEntityBrowserSettings(schemaSlug, { kind: "self" }),
					dataSources: buildPluginSavedViewDataSources([schemaSlug], { kind: "self" }),
				},
			],
		});
		yield* Effect.addFinalizer(() => uninstallTestProvider(untranslatedProvider));
		const user = yield* createAuthenticatedClient();
		const client = user.client;
		yield* setUserContentLanguage(client, "es");
		const entity = yield* seedEntity({
			userId: null,
			properties: {},
			externalId: id,
			name: sourceName,
			providerId: untranslatedProvider.providerId,
			entitySchema: {
				slug: makeEntitySchemaSlug(schemaSlug),
				owner: definitionOwner(untranslatedProvider.pluginId),
			},
		});
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ locale: "en-US" });
		yield* signInThroughHostedOAuth(page, user.email, user.password);
		yield* page.goto(
			`${getFrontendUrl()}${savedViewPath({
				kind: "plugin",
				slug: "translating-view",
				packageId: untranslatedProvider.manifest.metadata.packageId,
			})}`,
		);
		const runtime = page.locator("iframe").contentFrame();
		yield* pollUntil(
			"saved-view entity population without a translation",
			getEntity(client, entity.id).pipe(
				Effect.map((current) =>
					current.populationStatus.availability === "complete" &&
					current.translationStatus.availability === "none"
						? current
						: null,
				),
			),
		);
		yield* page.reload();
		yield* runtime
			.getByRole("heading", { level: 1, name: `Translating View ${id}` })
			.waitFor({ state: "visible" });
		yield* runtime.getByRole("radio", { name: "Table view" }).click();
		yield* runtime
			.getByText("2,043", { exact: true })
			.waitFor({ state: "visible", timeout: IMPORT_TIMEOUT });
		expect((yield* getEntity(client, entity.id)).translationStatus.availability).toBe("none");
		expect(yield* runtime.getByText(sourceName, { exact: true }).isVisible()).toBe(true);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("chooses an item type from global search and keeps the query when switching types", () =>
	Effect.gen(function* () {
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 800 } });
		yield* signInThroughHostedOAuth(page, email, password);
		yield* page.goto(`${getFrontendUrl()}/home`);
		yield* page.getByRole("link", { exact: true, name: "Books" }).first().waitFor();
		yield* page.keyboard.press("ControlOrMeta+K");
		const center = page.getByRole("dialog", { name: "Command center" });
		const query = "roadside picnic";
		yield* center.getByRole("combobox", { name: "Search commands" }).fill(query);
		yield* center.getByRole("option", { name: `Find "${query}" to add` }).waitFor();
		yield* page.keyboard.press("Enter");
		const chooser = page.getByRole("dialog", { name: "What are you adding?" });
		yield* chooser.getByRole("combobox").fill("Saved View Add Record");
		yield* chooser.getByRole("option", { name: "Saved View Add Record" }).click();
		yield* waitForInputValue(modalSearch(page), query);
		yield* dialog(page).getByText(PROVIDER_NAME, { exact: true }).waitFor();
		yield* dialog(page)
			.getByRole("button", { name: /Advanced options/ })
			.click();
		yield* dialog(page)
			.getByRole("textbox", { name: /Region/ })
			.fill("North");
		yield* dialog(page).getByRole("button", { name: "Apply" }).click();
		yield* dialog(page)
			.getByRole("button", { name: /Advanced options.*1/ })
			.waitFor();
		yield* dialog(page).getByRole("button", { name: "Saved View Add Record" }).click();
		yield* chooser.getByRole("option", { exact: true, name: "Exercise" }).click();
		yield* waitForInputValue(modalSearch(page), query);
		yield* dialog(page).getByRole("button", { name: "Done" }).click();
		yield* dialog(page).waitFor({ state: "hidden" });
		expect(new URL(page.url()).pathname).toBe("/home");
	}).pipe(PlaywrightSpawner.withBrowser),
);
it.live("imports through the configured renderer provider search and refreshes membership", () =>
	Effect.gen(function* () {
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage();
		yield* signInThroughHostedOAuth(page, email, password);
		yield* page.goto(`${viewUrl}?keep=1&layout=grid`);
		const frame = page.locator("iframe");
		const runtime = frame.contentFrame();
		yield* runtime.getByRole("heading", { level: 1, name: VIEW_NAME }).waitFor();
		yield* runtime.getByRole("button", { name: "Add", exact: true }).click();
		yield* dialog(page).waitFor({ state: "visible" });
		yield* page.waitForURL((url) => url.searchParams.get("add") === "true");
		expect(new URL(page.url()).searchParams.get("keep")).toBe("1");
		expect(new URL(page.url()).searchParams.get("layout")).toBe("grid");
		expect(yield* frame.getAttribute("inert")).not.toBeNull();
		yield* dialog(page).getByText(PROVIDER_NAME, { exact: true }).waitFor();
		yield* modalSearch(page).fill("result");
		const addFirst = dialog(page).getByRole("button", { name: `Add ${FIRST_RESULT_TITLE}` });
		yield* addFirst.waitFor({ state: "visible" });
		yield* addFirst.click();
		const adding = dialog(page).getByRole("status", { name: `Adding ${FIRST_RESULT_TITLE}` });
		yield* adding.waitFor({ state: "visible" });
		expect(yield* adding.getByText("Adding…", { exact: true }).isVisible()).toBe(true);
		expect(
			yield* adding.evaluate((element) => element.closest('[aria-busy="true"]') !== null),
		).toBe(true);
		yield* dialog(page)
			.getByRole("link", { name: `Open ${FIRST_RESULT_TITLE}` })
			.waitFor({ state: "visible", timeout: IMPORT_TIMEOUT });
		expect(yield* adding.count).toBe(0);
		expect(yield* dialog(page).isVisible()).toBe(true);
		expect(new URL(page.url()).searchParams.get("add")).toBe("true");

		yield* closedDialog(page);
		expect(new URL(page.url()).searchParams.get("keep")).toBe("1");
		expect(new URL(page.url()).searchParams.get("layout")).toBe("grid");
		yield* runtime
			.getByText(IMPORTED_NAME, { exact: true })
			.waitFor({ state: "visible", timeout: IMPORT_TIMEOUT });
		expect(yield* runtime.getByText(IMPORTED_NAME, { exact: true }).count).toBe(1);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("focuses the view search on / and releases it so page shortcuts return", () =>
	Effect.gen(function* () {
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 800 } });
		const runtime = yield* openSavedView(page);
		yield* pageSearch(runtime).waitFor({ state: "visible" });

		yield* page.keyboard.press("/");
		yield* waitForFocus(pageSearch(runtime), true);
		yield* page.keyboard.type("dune");
		yield* waitForInputValue(pageSearch(runtime), "dune");
		yield* waitForSearchParam(page, "dune");
		expect(yield* isFocused(pageSearch(runtime))).toBe(true);

		yield* page.keyboard.press("Escape");
		yield* waitForInputValue(pageSearch(runtime), "");
		yield* waitForSearchParam(page, null);
		expect(yield* isFocused(pageSearch(runtime))).toBe(true);

		yield* page.keyboard.press("Escape");
		yield* waitForFocus(pageSearch(runtime), false);

		yield* page.keyboard.press("a");
		yield* openedDialog(page);
		yield* closedDialog(page);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("suppresses view shortcuts while the provider modal owns the screen", () =>
	Effect.gen(function* () {
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 800 } });
		const runtime = yield* openSavedView(page);

		yield* headerAdd(runtime).click();
		yield* openedDialog(page);
		expect(yield* page.locator("iframe").getAttribute("inert")).not.toBeNull();

		yield* page.keyboard.press("/");
		yield* page.keyboard.press("a");
		expect(yield* isFocused(pageSearch(runtime))).toBe(false);
		expect(yield* dialog(page).count).toBe(1);
		expect(new URL(page.url()).searchParams.get("add")).toBe("true");

		yield* closedDialog(page);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("swaps the desktop add button for the mobile add affordances", () =>
	Effect.gen(function* () {
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 480, height: 900 } });
		yield* signInThroughHostedOAuth(page, email, password);
		yield* page.goto(viewUrl);
		const runtime = runtimeOf(page);
		yield* fab(runtime).waitFor({ state: "visible" });
		expect(yield* headerAdd(runtime).count).toBe(0);

		yield* runtime.getByRole("button", { name: "View options, 0 active filters" }).click();
		const sheet = runtime.getByRole("dialog", { name: "View options" });
		yield* sheet.waitFor({ state: "visible" });
		expect(yield* sheet.getByRole("combobox", { name: /^Add filter/ }).isVisible()).toBe(true);
		yield* runtime.getByRole("button", { name: "Close" }).click();
		yield* sheet.waitFor({ state: "hidden" });

		yield* runtime.getByRole("button", { name: "Search this view" }).click();
		yield* waitForFocus(pageSearch(runtime), true);
		yield* runtime.getByRole("button", { name: "Exit search" }).click();

		yield* fab(runtime).click();
		yield* openedDialog(page);
		yield* closedDialog(page);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live(
	"filters All Exercises by level and muscle, keeps the filters across reload, and clears them",
	() =>
		Effect.gen(function* () {
			const user = yield* createAuthenticatedClient();
			const { client } = user;
			const id = yield* randomUuid;
			const match = yield* createExerciseEntityFixture(client, { name: `Filter match ${id}` });
			yield* createExerciseEntityFixture(client, { name: `Filter other muscle ${id}` });
			yield* createExerciseEntityFixture(client, { level: "expert", name: `Filter expert ${id}` });
			const [{ schema: targetSchema }, targetRelationshipSchema] = yield* Effect.all([
				findFitnessEntitySchema(client, "exercise-target"),
				findFitnessRelationshipSchema(client, "exercise-targets"),
			]);
			const muscle = yield* createEntity(client, {
				name: `Filter chest ${id}`,
				entitySchema: targetSchema.reference,
				properties: { kind: "muscle_region" },
			});
			yield* createRelationship(client, {
				targetEntityId: muscle.id,
				properties: { role: "primary" },
				sourceEntityId: match.exerciseId,
				relationshipSchema: targetRelationshipSchema.reference,
			});

			const browser = yield* Playwright.Browser;
			const page = yield* browser.newPage({ viewport: { width: 1280, height: 800 } });
			yield* signInThroughHostedOAuth(page, user.email, user.password);
			yield* page.goto(`${getFrontendUrl()}/v/p/ryot/fitness/all-exercises`);
			const runtime = runtimeOf(page);
			const card = (name: string) => runtime.getByText(`${name} ${id}`, { exact: true });
			yield* card("Filter match").waitFor();
			yield* card("Filter other muscle").waitFor();
			yield* card("Filter expert").waitFor();

			const filtersDialog = runtime.getByRole("dialog", { exact: true, name: "Filters" });
			const addRule = (field: string) =>
				Effect.gen(function* () {
					yield* filtersDialog.getByRole("combobox", { name: /^Add filter/ }).click();
					yield* runtime.getByRole("option", { exact: true, name: field }).click();
				});
			yield* runtime.getByRole("button", { name: /^Filters/ }).click();
			yield* addRule("Level");
			yield* filtersDialog.getByRole("combobox", { exact: true, name: "Level values" }).click();
			yield* runtime.getByRole("option", { exact: true, name: "Beginner" }).click();
			yield* page.keyboard.press("Escape");
			yield* addRule("Muscles");
			yield* filtersDialog.getByRole("combobox", { exact: true, name: "Muscles" }).click();
			yield* runtime.getByRole("option", { exact: true, name: `Filter chest ${id}` }).click();
			yield* page.keyboard.press("Escape");
			yield* page.keyboard.press("Escape");
			yield* filtersDialog.waitFor({ state: "hidden" });

			const badge = runtime.getByRole("button", { exact: true, name: "Filters, 2 active filters" });
			yield* badge.waitFor();
			yield* card("Filter expert").waitFor({ state: "detached" });
			yield* card("Filter other muscle").waitFor({ state: "detached" });
			yield* card("Filter match").waitFor();
			expect(new URL(page.url()).searchParams.get("filters")).not.toBeNull();

			yield* page.reload();
			yield* runtime
				.getByRole("button", { exact: true, name: "Filters, 2 active filters" })
				.waitFor();
			yield* card("Filter match").waitFor();
			expect(yield* card("Filter expert").count).toBe(0);
			expect(yield* card("Filter other muscle").count).toBe(0);

			yield* runtime.getByRole("button", { exact: true, name: "Clear" }).click();
			yield* card("Filter expert").waitFor();
			yield* card("Filter other muscle").waitFor();
			yield* runtime
				.getByRole("button", { exact: true, name: "Filters, 0 active filters" })
				.waitFor();
			expect(new URL(page.url()).searchParams.get("filters")).toBeNull();
		}).pipe(PlaywrightSpawner.withBrowser),
);
