import { pluginPath, savedViewPath } from "@ryot-io/contract/modules/plugins/navigation";
import { EntitySchemaSlug } from "@ryot-io/contract/schema/brands";
import { fitnessPlugin } from "@ryot-io/fitness-plugin";
import { mediaPlugin } from "@ryot-io/media-plugin";
import { pluginExportSpecifier } from "@ryot-io/plugin-client-contract";
import {
	and,
	ascending,
	column,
	document as ryotqlDocument,
	eq,
	field,
	join,
	jsonPath,
	literal,
	rows,
	table,
} from "@ryot-io/ryotql";
import { filter, sort } from "@ryot-io/ryotql/authoring";
import { stringContaining } from "@ryot-io/testing/matchers";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect, Option, Schema } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import {
	buildPluginEntityBrowserSavedView,
	createAuthenticatedClient,
	createEntity,
	createEntitySchema,
	createEventFixture,
	createEventSchema,
	fixtureClientRevisionSelector,
	installFixtureClientPlugin,
	installTestDefinitions,
	listEntitySchemas,
	listEventSchemas,
	prepareClientPage,
	requireEventSchemaBySlug,
	uploadPermanentAsset,
} from "~/fixtures/kernel";
import { manifestText } from "~/fixtures/kernel/manifest-text";
import { createExerciseEntityFixture, seedExerciseWorkout } from "~/fixtures/plugins/fitness";
import { findMediaEntitySchema, seedGlobalShowEpisodeTree } from "~/fixtures/plugins/media";
import { assertCondition, requirePresent } from "~/support/assertions";
import { signInThroughHostedOAuth, waitForSearchParam } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getApiUrl, getFrontendUrl } from "~/support/harness-target";
import { nowIso } from "~/support/time";

const expectVisibleText = (locator: Playwright.Locator, text: string) =>
	Effect.gen(function* () {
		const match = locator.getByText(text, { exact: true }).filter({ visible: true });
		yield* match.waitFor({ state: "visible" });
		expect(yield* match.isVisible()).toBe(true);
	});

const activeClientFrame = (page: Playwright.Page) =>
	page.locator('main > div:not([aria-hidden="true"]) iframe');

const clientImportUrl = (frame: Playwright.Locator, specifier: string) =>
	Effect.gen(function* () {
		const text = yield* frame.contentFrame().locator("#ryot-client-importmap").textContent();
		const map = yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(
			requirePresent(text, "Client import map is missing"),
		);
		if (typeof map !== "object" || map === null || !("imports" in map)) {
			throw new Error("Client import map has no imports");
		}
		const imports = map.imports;
		if (typeof imports !== "object" || imports === null || !(specifier in imports)) {
			throw new Error(`Client import map has no ${specifier} entry`);
		}
		const url: unknown = Object.entries(imports).find(([name]) => name === specifier)?.[1];
		if (typeof url !== "string") {
			throw new Error(`Client import URL for ${specifier} is invalid`);
		}
		return url;
	});

it.live("retains the document and bridge across same-composition saved views", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const { exercise, exerciseId } = yield* createExerciseEntityFixture(client);
		const fitnessDependency = {
			scope: "system",
			packageId: fitnessPlugin.metadata.packageId,
		} as const;
		const exerciseSubject = [
			{ slug: EntitySchemaSlug.make("exercise"), owner: { kind: "package", ...fitnessDependency } },
		] as const;
		const installed = yield* installTestDefinitions({
			client,
			dependencies: { fitness: fitnessDependency },
			pluginSlug: `composition-${yield* randomUuid}`,
			savedViews: [
				buildPluginEntityBrowserSavedView({
					sortOrder: 0,
					slug: "first-view",
					entityIds: [exerciseId],
					schemas: exerciseSubject,
					name: "Composition first view",
				}),
				buildPluginEntityBrowserSavedView({
					sortOrder: 1,
					slug: "second-view",
					entityIds: [exerciseId],
					schemas: exerciseSubject,
					name: "Composition second view",
				}),
			],
		});
		const firstReference = {
			slug: "first-view",
			kind: "plugin" as const,
			pluginId: installed.pluginId,
		};
		const secondReference = {
			slug: "second-view",
			kind: "plugin" as const,
			pluginId: installed.pluginId,
		};
		const firstPage = yield* prepareClientPage(client, firstReference);
		const secondPage = yield* prepareClientPage(client, secondReference);
		expect(firstPage.composition.hash).toBe(secondPage.composition.hash);

		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const { catalog, revision } = yield* apps.arrangement();
		const firstDestination = requirePresent(
			catalog.find((item) => item.slug === "first-view"),
			"First view destination",
		);
		const secondDestination = requirePresent(
			catalog.find((item) => item.slug === "second-view"),
			"Second view destination",
		);
		yield* apps.replaceSelection({
			payload: {
				submittedAt: nowIso(),
				expectedRevision: revision,
				idempotencyKey: yield* randomUuid,
				selection: [firstDestination.key, secondDestination.key],
			},
		});

		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage();
		yield* signInThroughHostedOAuth(page, email, password);
		const requests: string[] = [];
		yield* page.use((nativePage) => {
			nativePage.on("request", (request) => requests.push(new URL(request.url()).pathname));
			return Promise.resolve();
		});
		const firstUrl = `${getFrontendUrl()}${savedViewPath({
			kind: "plugin",
			slug: "first-view",
			packageId: installed.metadata.packageId,
		})}`;
		const secondUrl = `${getFrontendUrl()}${savedViewPath({
			kind: "plugin",
			slug: "second-view",
			packageId: installed.metadata.packageId,
		})}`;
		yield* page.goto(firstUrl);
		const frame = activeClientFrame(page);
		yield* frame
			.contentFrame()
			.getByRole("heading", { level: 1, name: "Composition first view" })
			.waitFor();
		yield* frame.contentFrame().getByRole("link", { exact: true, name: exercise.name }).waitFor();
		const iframe = Option.getOrThrow(yield* frame.elementHandle());
		const srcDoc = yield* frame.getAttribute("srcdoc");
		expect(srcDoc).not.toBeNull();
		expect(yield* frame.getAttribute("src")).toBeNull();
		const runtimeUrl = yield* clientImportUrl(frame, "@ryot-io/plugin-client-sdk/plugin");
		expect(runtimeUrl).toMatch(/^\/api\/page-bundles\/[a-f0-9]{64}\/public\//);
		yield* frame
			.contentFrame()
			.locator("body")
			.evaluate((body) => body.setAttribute("data-e2e-runtime", "retained"));
		const before = requests.length;
		expect(requests).toContain("/api/pages/document");
		yield* page
			.getByTestId("desktop-sidebar")
			.getByRole("link", { exact: true, name: "Composition second view" })
			.click();
		yield* page.waitForURL(secondUrl);
		yield* frame
			.contentFrame()
			.getByRole("heading", { level: 1, name: "Composition second view" })
			.waitFor();
		yield* frame.contentFrame().getByRole("link", { exact: true, name: exercise.name }).waitFor();
		expect(yield* frame.evaluate((current, original) => current === original, iframe)).toBe(true);
		expect(yield* frame.getAttribute("srcdoc")).toBe(srcDoc);
		expect(yield* frame.contentFrame().locator("body").getAttribute("data-e2e-runtime")).toBe(
			"retained",
		);
		expect(yield* clientImportUrl(frame, "@ryot-io/plugin-client-sdk/plugin")).toBe(runtimeUrl);
		expect(requests.slice(before).filter((path) => path === "/api/pages/document")).toEqual([]);
		expect(requests.slice(before).filter((path) => path.startsWith("/api/page-bundles/"))).toEqual(
			[],
		);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("renders a page from an installed client plugin and transitions to a shipped view", () =>
	Effect.gen(function* () {
		const apiUrl = getApiUrl();
		const { email, client, password } = yield* createAuthenticatedClient();
		const installation = yield* installFixtureClientPlugin(client);

		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const { catalog, revision } = yield* apps.arrangement();
		const music = requirePresent(
			catalog.find((item) => item.slug === "all-music"),
			"Music destination",
		);
		yield* apps.replaceSelection({
			payload: {
				submittedAt: nowIso(),
				selection: [music.key],
				expectedRevision: revision,
				idempotencyKey: yield* randomUuid,
			},
		});
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage();
		yield* signInThroughHostedOAuth(page, email, password);
		yield* page.goto(`${getFrontendUrl()}${pluginPath(installation.packageId)}`);

		const frame = activeClientFrame(page);
		yield* frame.waitFor({ state: "visible" });
		expect(yield* page.locator("iframe").count).toBe(1);
		yield* frame
			.contentFrame()
			.locator(fixtureClientRevisionSelector("A"))
			.waitFor({ state: "visible" });
		const privateModule = yield* clientImportUrl(
			frame,
			pluginExportSpecifier({ scope: "user", packageId: installation.packageId }, "fixture-home"),
		);
		expect(privateModule).toMatch(
			/^\/api\/page-bundles\/[a-f0-9]{64}\/[A-Za-z0-9_-]{43}\/module\.js$/,
		);
		const runtimeUrl = yield* clientImportUrl(frame, "@ryot-io/plugin-client-sdk/plugin");
		expect(runtimeUrl).toMatch(/^\/api\/page-bundles\/[a-f0-9]{64}\/public\//);
		const runtimeResponse = yield* page.use((nativePage) =>
			nativePage.context().request.get(new URL(runtimeUrl, apiUrl).href),
		);
		const runtimeCache = {
			status: runtimeResponse.status(),
			cache: runtimeResponse.headers()["cache-control"],
		};
		yield* page.use(() => runtimeResponse.dispose());
		expect(runtimeCache.status).toBe(200);
		expect(runtimeCache.cache).toBe("public, max-age=31536000, immutable");

		const sidebar = page.getByTestId("desktop-sidebar");
		yield* sidebar.getByText("More pages", { exact: true }).click();
		yield* sidebar.getByRole("link", { exact: true, name: "Music" }).click();
		yield* page.waitForURL(
			`${getFrontendUrl()}${savedViewPath({ kind: "plugin", slug: "all-music", packageId: mediaPlugin.metadata.packageId })}`,
		);
		const mediaFrame = activeClientFrame(page);
		yield* mediaFrame.contentFrame().getByRole("heading", { level: 1, name: "Music" }).waitFor();
		expect(yield* clientImportUrl(mediaFrame, "@ryot-io/plugin-client-sdk/plugin")).toBe(
			runtimeUrl,
		);
		const shippedModule = yield* clientImportUrl(
			mediaFrame,
			pluginExportSpecifier(
				{ scope: "system", packageId: mediaPlugin.metadata.packageId },
				"media-card",
			),
		);
		expect(shippedModule).toMatch(/^\/api\/page-bundles\/[a-f0-9]{64}\/public\/module\.js$/);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("keeps configured entity-browser controls within their declared source", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const pluginSlug = `browser-controls-${yield* randomUuid}`;
		const schema = yield* createEntitySchema(client, {
			pluginSlug,
			name: manifestText("Browser controls"),
		});
		const [alpha, zulu, excluded] = yield* Effect.all([
			createEntity(client, {
				name: "01 Alpha member",
				properties: { title: "Alpha" },
				entitySchema: schema.reference,
			}),
			createEntity(client, {
				name: "02 Zulu member",
				properties: { title: "Zulu" },
				entitySchema: schema.reference,
			}),
			createEntity(client, {
				name: "00 Alpha excluded",
				properties: { title: "Alpha" },
				entitySchema: schema.reference,
			}),
		]);
		const base = buildPluginEntityBrowserSavedView({
			slug: "configured-browser",
			entityIds: [alpha.id, zulu.id],
			name: "Configured item browser",
			schemas: [{ slug: schema.slug, owner: { kind: "self" } }],
		});
		const source = requirePresent(base.dataSources.queries.entities, "Browser source missing");
		assertCondition(source.output.type === "rows", "Expected browser rows");
		const entity = table("entity", "browserEntity");
		const installed = yield* installTestDefinitions({
			client,
			pluginSlug,
			savedViews: [
				{
					...base,
					settings: {
						...base.settings,
						pageSize: 10,
						layouts: ["grid", "list", "table"],
						controls: { sort: true, search: "search" },
						tableColumns: [
							{ displayKind: "text", field: "entitySchemaSlug", label: manifestText("Schema") },
							{ field: "name", displayKind: "text", label: manifestText("Name") },
						],
					},
					dataSources: {
						...base.dataSources,
						queries: {
							entities: {
								...source,
								output: {
									...source.output,
									orderBy: sort([
										ascending(column(entity, "name")),
										ascending(column(entity, "id")),
									]),
								},
							},
						},
						controls: {
							sort: {
								kind: "outputs",
								query: "entities",
								fields: [
									{
										key: "name",
										type: "text",
										kind: "value",
										field: "name",
										label: "Name",
										sort: {
											label: "Name",
											ascending: "A–Z",
											descending: "Z–A",
											defaultDirection: "asc",
										},
									},
								],
							},
						},
					},
				},
			],
		});

		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage();
		yield* signInThroughHostedOAuth(page, email, password);
		yield* page.goto(
			`${getFrontendUrl()}${savedViewPath({
				kind: "plugin",
				slug: "configured-browser",
				packageId: installed.metadata.packageId,
			})}?keep=1&layout=table`,
		);
		const runtime = activeClientFrame(page).contentFrame();
		yield* runtime.getByRole("heading", { level: 1, name: "Configured item browser" }).waitFor();
		yield* runtime.getByText(alpha.name, { exact: true }).waitFor({ state: "visible" });
		expect(yield* runtime.getByRole("button", { name: "Add", exact: true }).count).toBe(0);
		expect(yield* runtime.getByRole("columnheader").allInnerTexts()).toEqual(["Schema", "Name"]);
		expect(yield* runtime.locator("tbody tr").allInnerTexts()).toEqual<unknown>([
			stringContaining("01 Alpha member"),
			stringContaining("02 Zulu member"),
		]);
		expect(yield* runtime.getByText(excluded.name, { exact: true }).count).toBe(0);

		yield* runtime.getByRole("searchbox", { name: "Search Configured item browser" }).fill("Alpha");
		yield* waitForSearchParam(page, "Alpha");
		expect(new URL(page.url()).searchParams.get("keep")).toBe("1");
		yield* runtime.getByText("02 Zulu member", { exact: true }).waitFor({ state: "hidden" });
		yield* runtime.getByRole("searchbox", { name: "Search Configured item browser" }).fill("");
		yield* waitForSearchParam(page, null);

		yield* runtime.getByRole("button", { name: /Filters/ }).click();
		yield* runtime.getByRole("combobox", { name: "Sort by: Default order" }).click();
		yield* runtime.getByRole("option", { exact: true, name: "Name" }).click();
		yield* page.waitForURL((url) => url.searchParams.get("sort") === "name-asc");
		yield* runtime.getByRole("button", { name: "Sort direction: A–Z" }).click();
		yield* page.waitForURL((url) => url.searchParams.get("sort") === "name-desc");
		yield* page.keyboard.press("Escape");
		expect(new URL(page.url()).searchParams.get("keep")).toBe("1");
		expect(yield* runtime.locator("tbody tr").allInnerTexts()).toEqual<unknown>([
			stringContaining("02 Zulu member"),
			stringContaining("01 Alpha member"),
		]);

		yield* runtime.getByRole("radio", { name: "List view" }).click();
		yield* page.waitForURL((url) => url.searchParams.get("layout") === "list");
		const params = new URL(page.url()).searchParams;
		expect(params.get("keep")).toBe("1");
		expect(params.get("sort")).toBe("name-desc");
		expect(yield* runtime.getByText(excluded.name, { exact: true }).count).toBe(0);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("warms private Pokemon presentation files without evaluating them until pagination", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const installation = yield* installFixtureClientPlugin(client, "A", "", true);
		const fallbackPluginSlug = `lazy-fallback-${yield* randomUuid}`;
		const fallbackSchema = yield* createEntitySchema(client, {
			pluginSlug: fallbackPluginSlug,
			name: manifestText("Lazy presentation fallback"),
		});
		const fallback = yield* Effect.forEach(["01 Fallback", "02 Fallback"], (name) =>
			createEntity(client, {
				name,
				properties: { title: name },
				entitySchema: fallbackSchema.reference,
			}),
		);
		const pokemonSchema = requirePresent(
			(yield* listEntitySchemas(client, {
				slugs: ["pokemon"],
				pluginId: installation.pluginId,
			}))[0],
			"Fixture Pokemon schema was not registered",
		);
		const pokemon = yield* createEntity(client, {
			name: "03 Lazy Bulbasaur",
			entitySchema: pokemonSchema.reference,
			properties: {
				height: 7,
				weight: 69,
				pokedexNumber: 1,
				abilities: ["Overgrow"],
				types: ["Grass", "Poison"],
			},
		});
		const fixtureDependency = { scope: "user", packageId: installation.packageId } as const;
		const installed = yield* installTestDefinitions({
			client,
			pluginSlug: fallbackPluginSlug,
			dependencies: { fixture: fixtureDependency },
			savedViews: [
				buildPluginEntityBrowserSavedView({
					slug: "lazy-presentation",
					name: "Private lazy presentation",
					entityIds: [...fallback.map(({ id }) => id), pokemon.id],
					schemas: [
						{ owner: { kind: "self" }, slug: fallbackSchema.slug },
						{
							slug: EntitySchemaSlug.make("pokemon"),
							owner: { kind: "package", ...fixtureDependency },
						},
					],
				}),
			],
		});

		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage();
		yield* signInThroughHostedOAuth(page, email, password);
		const requested: string[] = [];
		const finished: string[] = [];
		const responseStatuses = new Map<string, number>();
		yield* page.use((nativePage) => {
			nativePage.on("request", (request) => requested.push(new URL(request.url()).pathname));
			nativePage.on("response", (response) =>
				responseStatuses.set(new URL(response.url()).pathname, response.status()),
			);
			nativePage.on("requestfinished", (request) => finished.push(new URL(request.url()).pathname));
			return Promise.resolve();
		});
		yield* page.goto(
			`${getFrontendUrl()}${savedViewPath({
				kind: "plugin",
				slug: "lazy-presentation",
				packageId: installed.metadata.packageId,
			})}`,
		);
		const frame = activeClientFrame(page);
		const runtime = frame.contentFrame();
		yield* runtime.getByRole("heading", { level: 1, name: "Private lazy presentation" }).waitFor();
		yield* expectVisibleText(runtime.locator("body"), "01 Fallback");
		yield* expectVisibleText(runtime.locator("body"), "02 Fallback");
		expect(yield* runtime.locator("article").count).toBe(2);
		const privateModule = yield* clientImportUrl(
			frame,
			pluginExportSpecifier({ scope: "user", packageId: installation.packageId }, "pokemon-card"),
		);
		expect(privateModule).toMatch(
			/^\/api\/page-bundles\/[a-f0-9]{64}\/[A-Za-z0-9_-]{43}\/module\.js$/,
		);
		const privateBase = privateModule.slice(0, privateModule.lastIndexOf("/") + 1);
		const warmedFiles = yield* runtime.locator("link").evaluateAll(
			(links, base) =>
				links.flatMap((link) => {
					const href = link.getAttribute("href");
					return href?.startsWith(base) ? [href] : [];
				}),
			privateBase,
		);
		expect(warmedFiles).toContain(privateModule);
		expect(warmedFiles).toContain(`${privateBase}module.css`);
		expect(
			warmedFiles.some((path) => path.startsWith(`${privateBase}asset-`) && path.endsWith(".png")),
		).toBe(true);
		yield* page.use((nativePage) =>
			Promise.all(
				warmedFiles.map((path) =>
					finished.includes(path)
						? Promise.resolve()
						: nativePage.waitForEvent("requestfinished", {
								predicate: (request) => new URL(request.url()).pathname === path,
							}),
				),
			),
		);
		expect(warmedFiles.every((path) => requested.includes(path))).toBe(true);
		for (const path of warmedFiles) {
			expect(responseStatuses.get(path)).toBe(200);
		}
		expect(
			yield* runtime.locator("html").getAttribute("data-e2e-pokemon-presentation-evaluated"),
		).toBeNull();

		const requestsBeforePagination = requested.length;
		yield* runtime.getByRole("button", { name: "Load more" }).click();
		const pokemonCard = runtime.locator(`[data-entity-id="${pokemon.id}"][data-layout="card"]`);
		yield* expectVisibleText(pokemonCard, pokemon.name);
		yield* expectVisibleText(pokemonCard, "Grass");
		expect(
			yield* runtime.locator("html").getAttribute("data-e2e-pokemon-presentation-evaluated"),
		).toBe("true");
		expect(
			requested.slice(requestsBeforePagination).filter((path) => path.startsWith(privateBase)),
		).toEqual([]);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live(
	"renders composite-key results-table rows with ordered nullable cells and entity links",
	() =>
		Effect.gen(function* () {
			const { email, client, password } = yield* createAuthenticatedClient();
			const pluginSlug = `results-table-${yield* randomUuid}`;
			const schema = yield* createEntitySchema(client, {
				pluginSlug,
				name: manifestText("Results table item"),
			});
			const eventSchema = yield* createEventSchema(client, {
				entitySchema: schema.reference,
				name: manifestText("Results table event"),
				slug: `results-table-event-${yield* randomUuid}`,
			});
			const entity = yield* createEntity(client, {
				name: "Shared results entity",
				entitySchema: schema.reference,
				properties: { title: "Shared" },
			});
			for (const [occurredAt, note] of [
				["2026-09-07T08:00:00.000Z", "First row"],
				["2026-09-07T09:00:00.000Z", "Second row"],
			] as const) {
				yield* createEventFixture(client, {
					occurredAt,
					entityId: entity.id,
					properties: { note },
					eventSchemaSlug: eventSchema.slug,
				});
			}
			const viewName = `Results table ${yield* randomUuid}`;
			const eventTable = table("event", "resultEvent");
			const entityTable = table("entity", "resultEntity");
			const installed = yield* installTestDefinitions({
				client,
				pluginSlug,
				savedViews: [
					{
						sortOrder: 0,
						icon: "table",
						slug: "results-table-view",
						name: manifestText(viewName),
						renderer: { kind: "kernel", name: "results-table" },
						settings: {
							pageSize: 10,
							sourceName: "events",
							controls: { filter: true },
							rowKeyFields: ["entityId", "occurredAt"],
							entityLink: { entityIdField: "entityId" },
							columns: [
								{ field: "note", displayKind: "text", label: manifestText("Note") },
								{ field: "occurredAt", displayKind: "date", label: manifestText("Occurred") },
								{ field: "missing", displayKind: "managed-asset", label: manifestText("Missing") },
							],
						},
						dataSources: {
							controls: {
								filter: {
									kind: "outputs",
									query: "events",
									fields: [
										{ key: "note", type: "text", field: "note", kind: "value", label: "Note" },
									],
								},
							},
							...ryotqlDocument({
								events: rows(eventTable, {
									limit: 10,
									orderBy: [ascending(column(eventTable, "occurredAt"))],
									joins: [
										join(
											"inner",
											entityTable,
											eq(column(entityTable, "id"), column(eventTable, "entityId")),
										),
									],
									where: and(
										eq(column(eventTable, "entityId"), literal(entity.id)),
										filter(),
										eq(column(eventTable, "eventSchemaSlug"), literal(eventSchema.slug)),
									),
									fields: [
										field("entityId", column(entityTable, "id")),
										field("occurredAt", column(eventTable, "occurredAt")),
										field("note", jsonPath(column(eventTable, "properties"), "note")),
										field("missing", jsonPath(column(eventTable, "properties"), "missing")),
									],
								}),
							}),
						},
					},
				],
			});

			const browser = yield* Playwright.Browser;
			const page = yield* browser.newPage();
			yield* signInThroughHostedOAuth(page, email, password);
			yield* page.goto(
				`${getFrontendUrl()}${savedViewPath({
					kind: "plugin",
					slug: "results-table-view",
					packageId: installed.metadata.packageId,
				})}`,
			);
			const runtime = activeClientFrame(page).contentFrame();
			yield* runtime.getByRole("heading", { level: 1, name: viewName }).waitFor();
			const tableRows = runtime.locator("tbody tr");
			yield* tableRows.nth(1).waitFor();
			expect(yield* runtime.getByRole("columnheader").allInnerTexts()).toEqual([
				"Note",
				"Occurred",
				"Missing",
			]);
			expect(yield* tableRows.count).toBe(2);
			expect(yield* tableRows.allInnerTexts()).toEqual<unknown>([
				stringContaining("First row"),
				stringContaining("Second row"),
			]);
			expect(yield* tableRows.locator("td:last-child").allInnerTexts()).toEqual(["", ""]);
			expect(yield* tableRows.getByRole("link").count).toBe(2);
			expect(yield* tableRows.getByRole("link").first().getAttribute("href")).toContain(entity.id);
			expect((yield* tableRows.allInnerTexts()).every((row) => !row.includes("2026-09-07T"))).toBe(
				true,
			);

			yield* createEventFixture(client, {
				entityId: entity.id,
				properties: { note: "Third row" },
				eventSchemaSlug: eventSchema.slug,
				occurredAt: "2026-09-07T10:00:00.000Z",
			});
			yield* page.reload();
			yield* runtime.getByRole("heading", { level: 1, name: viewName }).waitFor();
			yield* tableRows.getByText("Third row", { exact: true }).waitFor({ state: "visible" });
			expect(yield* tableRows.count).toBe(3);

			const filtersDialog = runtime.getByRole("dialog", { exact: true, name: "Filters" });
			yield* runtime.getByRole("button", { name: /^Filters/ }).click();
			yield* filtersDialog.getByRole("combobox", { name: /^Add filter/ }).click();
			yield* runtime.getByRole("option", { exact: true, name: "Note" }).click();
			yield* filtersDialog.getByRole("textbox", { name: "Note value" }).fill("Second");
			yield* page.keyboard.press("Escape");
			yield* filtersDialog.waitFor({ state: "hidden" });
			yield* runtime
				.getByRole("button", { exact: true, name: "Filters, 1 active filter" })
				.waitFor();
			yield* tableRows.nth(1).waitFor({ state: "detached" });
			yield* tableRows.getByText("Second row", { exact: true }).waitFor({ state: "visible" });
			expect(yield* tableRows.allInnerTexts()).toEqual<unknown>([stringContaining("Second row")]);
			expect(new URL(page.url()).searchParams.get("filters")).not.toBeNull();

			yield* page.reload();
			yield* runtime.getByRole("heading", { level: 1, name: viewName }).waitFor();
			yield* runtime
				.getByRole("button", { exact: true, name: "Filters, 1 active filter" })
				.waitFor();
			yield* tableRows.getByText("Second row", { exact: true }).waitFor({ state: "visible" });
			expect(yield* tableRows.count).toBe(1);
		}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("keeps one rich mixed entity browser runtime across pagination and layouts", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const installation = yield* installFixtureClientPlugin(client);
		const showArtwork =
			'<svg xmlns="http://www.w3.org/2000/svg" width="60" height="90"><rect width="60" height="90" fill="#7c3aed"/></svg>';
		const showArtworkUrl = "https://images.test/composed-show.svg";
		const pokemonArtwork = yield* uploadPermanentAsset(client, {
			contentType: "image/svg+xml",
			fileName: "composed-pokemon.svg",
			body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><circle cx="40" cy="40" r="40" fill="#16a34a"/></svg>',
		});
		const mixedPluginSlug = `mixed-fallback-${yield* randomUuid}`;
		const fallbackSchema = yield* createEntitySchema(client, {
			pluginSlug: mixedPluginSlug,
			name: manifestText("Mixed fallback"),
		});
		const fallbackEntities = yield* Effect.forEach(
			["01 Alpha fallback", "02 Beta fallback"],
			(name) =>
				createEntity(client, {
					name,
					properties: { title: name },
					entitySchema: fallbackSchema.reference,
				}),
		);
		const { showId, episodeId } = yield* seedGlobalShowEpisodeTree(client, {
			showName: "03 Composed Tracer Show",
			showProperties: {
				publishYear: 2025,
				productionStatus: "Returning Series",
				images: [{ type: "remote", purpose: "cover", url: showArtworkUrl }],
			},
		});
		const { schema: episodeSchema } = yield* findMediaEntitySchema(client, "show-episode");
		const episodeProgressSchema = requireEventSchemaBySlug(
			yield* listEventSchemas(client, episodeSchema.reference),
			"progress",
		);
		yield* client.call((c) =>
			c.events.create({
				payload: [
					{
						entityId: episodeId,
						properties: { progressPercent: 50 },
						occurredAt: "2026-09-07T08:30:00.000Z",
						eventSchemaSlug: episodeProgressSchema.id,
					},
				],
			}),
		);
		const { exercise, exerciseId } = yield* createExerciseEntityFixture(client, {
			kind: "reps_and_weight",
			name: "Composed Strength Exercise",
		});
		const { workoutId } = yield* seedExerciseWorkout(client, {
			exerciseId,
			endedAt: "2026-09-07T09:30:00.000Z",
			name: "04 Composed Strength Workout",
			startedAt: "2026-09-07T08:00:00.000Z",
			sets: [
				{
					occurredAt: "2026-09-07T08:15:00.000Z",
					properties: { reps: 8, weight: 60, setLot: "normal" },
				},
			],
		});
		const pokemonSchema = requirePresent(
			(yield* listEntitySchemas(client, {
				slugs: ["pokemon"],
				pluginId: installation.pluginId,
			}))[0],
			"Fixture Pokemon schema was not registered",
		);
		const pokemon = yield* createEntity(client, {
			name: "05 Composed Bulbasaur",
			entitySchema: pokemonSchema.reference,
			properties: {
				height: 7,
				weight: 69,
				pokedexNumber: 1,
				images: [pokemonArtwork],
				types: ["Grass", "Poison"],
				abilities: ["Overgrow", "Chlorophyll"],
				sourceUrl: "https://example.invalid/pokemon/bulbasaur",
			},
		});
		const mediaDependency = { scope: "system", packageId: mediaPlugin.metadata.packageId } as const;
		const fitnessDependency = {
			scope: "system",
			packageId: fitnessPlugin.metadata.packageId,
		} as const;
		const fixtureDependency = { scope: "user", packageId: installation.packageId } as const;
		const installed = yield* installTestDefinitions({
			client,
			pluginSlug: mixedPluginSlug,
			dependencies: {
				media: mediaDependency,
				fitness: fitnessDependency,
				fixture: fixtureDependency,
			},
			savedViews: [
				buildPluginEntityBrowserSavedView({
					slug: "mixed-browser",
					name: "Mixed item browser",
					entityIds: [...fallbackEntities.map(({ id }) => id), showId, workoutId, pokemon.id],
					schemas: [
						{ owner: { kind: "self" }, slug: fallbackSchema.slug },
						{ slug: EntitySchemaSlug.make("show"), owner: { kind: "package", ...mediaDependency } },
						{
							slug: EntitySchemaSlug.make("workout"),
							owner: { kind: "package", ...fitnessDependency },
						},
						{
							slug: EntitySchemaSlug.make("pokemon"),
							owner: { kind: "package", ...fixtureDependency },
						},
					],
				}),
			],
		});

		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage();
		yield* page.use((native) =>
			native
				.context()
				.route(showArtworkUrl, (route) =>
					route.fulfill({ body: showArtwork, contentType: "image/svg+xml" }),
				),
		);
		yield* signInThroughHostedOAuth(page, email, password);
		yield* page.goto("about:blank");
		const assetRequests: string[] = [];
		yield* page.use((nativePage) => {
			nativePage.on("request", (request) => {
				const path = new URL(request.url()).pathname;
				if (path.startsWith("/api/page-bundles/")) {
					assetRequests.push(path);
				}
			});
			return Promise.resolve();
		});
		yield* page.goto(
			`${getFrontendUrl()}${savedViewPath({
				kind: "plugin",
				slug: "mixed-browser",
				packageId: installed.metadata.packageId,
			})}`,
		);

		const frame = activeClientFrame(page);
		yield* frame.waitFor({ state: "visible" });
		const iframe = Option.getOrThrow(yield* frame.elementHandle());
		const runtime = frame.contentFrame();
		yield* runtime
			.getByRole("heading", { level: 1, name: "Mixed item browser" })
			.waitFor({ state: "visible" });
		const fitnessModule = yield* clientImportUrl(
			frame,
			pluginExportSpecifier(
				{ scope: "system", packageId: fitnessPlugin.metadata.packageId },
				"workout-card",
			),
		);
		expect(fitnessModule).toMatch(/^\/api\/page-bundles\/[a-f0-9]{64}\/public\/module\.js$/);
		const fitnessCss = fitnessModule.replace(/module\.js$/, "module.css");
		yield* expectVisibleText(runtime.locator("body"), "01 Alpha fallback");
		yield* expectVisibleText(runtime.locator("body"), "02 Beta fallback");
		expect(yield* runtime.locator("article").count).toBe(2);
		expect(assetRequests).not.toContain(fitnessModule);
		expect(assetRequests).not.toContain(fitnessCss);
		yield* runtime.locator("body").evaluate((body) => body.setAttribute("data-e2e-page", "stable"));

		yield* runtime.getByRole("button", { name: "Count all" }).click();
		yield* expectVisibleText(runtime.locator("body"), "2 of 5 results");
		yield* runtime.getByRole("button", { name: "Load more" }).click();
		yield* runtime
			.getByRole("link", { exact: true, name: "04 Composed Strength Workout" })
			.waitFor({ state: "visible" });
		expect(assetRequests).toContain(fitnessModule);
		expect(assetRequests).toContain(fitnessCss);
		yield* runtime.locator("article").nth(3).waitFor({ state: "visible" });
		expect(yield* runtime.locator("article").count).toBe(4);
		yield* runtime.locator("body").evaluate((body) => {
			const observer = new MutationObserver(() => {
				if (body.querySelector('button[aria-label="Loading more results"]')) {
					body.setAttribute("data-e2e-background-append", "true");
				}
				if (body.querySelector('section[aria-busy="true"]')) {
					body.setAttribute("data-e2e-background-started", "true");
				} else if (body.getAttribute("data-e2e-background-started") === "true") {
					body.setAttribute("data-e2e-background-complete", "true");
					observer.disconnect();
				}
			});
			observer.observe(body, {
				subtree: true,
				childList: true,
				attributes: true,
				attributeFilter: ["aria-busy", "aria-label"],
			});
			document.dispatchEvent(new Event("visibilitychange"));
		});
		yield* runtime
			.locator("body")
			.waitForFunction((body) => body.getAttribute("data-e2e-background-complete") === "true");
		expect(yield* runtime.locator("body").getAttribute("data-e2e-background-append")).toBeNull();
		expect(yield* runtime.locator("article").count).toBe(4);
		yield* runtime.getByRole("button", { name: "Load more" }).click();
		yield* runtime
			.getByRole("link", { exact: true, name: "05 Composed Bulbasaur" })
			.waitFor({ state: "visible" });
		expect(yield* runtime.locator("article").count).toBe(5);
		const gridRows = yield* runtime.locator("article").allInnerTexts();
		expect(gridRows[0]).toContain("01 Alpha fallback");
		expect(gridRows[1]).toContain("02 Beta fallback");
		expect(gridRows[2]).toContain("03 Composed Tracer Show");
		expect(gridRows[3]).toContain("04 Composed Strength Workout");
		expect(gridRows[4]).toContain("05 Composed Bulbasaur");

		const expectRichEntities = (
			show: Playwright.Locator,
			workout: Playwright.Locator,
			pokemonItem: Playwright.Locator,
		) =>
			Effect.gen(function* () {
				yield* expectVisibleText(show, "03 Composed Tracer Show");
				yield* expectVisibleText(show, "2025");
				yield* expectVisibleText(show, "Returning Series");
				yield* expectVisibleText(show, "1 stored season · 1 aired episode · 1 episode in progress");
				const showImage = show.locator("img");
				yield* showImage.waitFor({ state: "visible" });
				yield* showImage.waitForFunction(
					(image) => image instanceof HTMLImageElement && image.naturalWidth === 60,
				);
				expect(
					yield* showImage.evaluate((image) =>
						image instanceof HTMLImageElement ? image.naturalWidth : -1,
					),
				).toBe(60);

				yield* expectVisibleText(workout, "04 Composed Strength Workout");
				yield* expectVisibleText(workout, "1h 30m");
				expect(yield* workout.locator("img").count).toBe(0);
				yield* expectVisibleText(workout, "60 kg × 8");

				yield* expectVisibleText(pokemonItem, "05 Composed Bulbasaur");
				yield* expectVisibleText(pokemonItem, "Grass");
				yield* expectVisibleText(pokemonItem, "Poison");
				const pokemonImage = pokemonItem.locator("img");
				yield* pokemonImage.waitFor({ state: "visible" });
				yield* pokemonImage.waitForFunction(
					(image) => image instanceof HTMLImageElement && image.naturalWidth === 80,
				);
				expect(
					yield* pokemonImage.evaluate((image) =>
						image instanceof HTMLImageElement ? image.naturalWidth : -1,
					),
				).toBe(80);
				yield* pokemonItem.getByRole("button", { name: "Show details" }).click();
				yield* expectVisibleText(pokemonItem, "Overgrow and Chlorophyll");
				yield* expectVisibleText(pokemonItem, "7 dm");
				yield* expectVisibleText(pokemonItem, "69 hg");
			});

		const showGrid = runtime.locator(`[data-entity-id="${showId}"][data-layout="grid"]`);
		const workoutGrid = runtime.locator(`[data-entity-id="${workoutId}"][data-layout="grid"]`);
		const pokemonGrid = runtime.locator(`[data-entity-id="${pokemon.id}"][data-layout="card"]`);
		yield* expectRichEntities(showGrid, workoutGrid, pokemonGrid);
		yield* expectVisibleText(workoutGrid, "Mon, Sep 7 · 8:00 AM");
		yield* expectVisibleText(workoutGrid, exercise.name);
		const runtimeUrl = yield* clientImportUrl(frame, "@ryot-io/plugin-client-sdk/plugin");
		const runtimeBase = runtimeUrl.slice(0, runtimeUrl.lastIndexOf("/") + 1);
		const fontRequests = assetRequests.filter((path) => path.endsWith(".woff2"));
		expect(assetRequests).toContain(`${runtimeBase}runtime.css`);
		expect(fontRequests.length).toBeGreaterThan(0);
		expect(fontRequests.every((path) => path.startsWith(runtimeBase))).toBe(true);
		const expectedViewContext = {
			savedView: { kind: "plugin", slug: "mixed-browser", pluginId: installed.pluginId },
		};
		expect(
			yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(
				requirePresent(
					yield* pokemonGrid.getAttribute("data-view-context"),
					"Pokemon grid view context is missing",
				),
			),
		).toEqual(expectedViewContext);

		yield* runtime.getByRole("radio", { name: "List view" }).click();
		const showList = runtime.locator(`[data-entity-id="${showId}"][data-layout="list"]`);
		const workoutList = runtime.locator(`[data-entity-id="${workoutId}"][data-layout="list"]`);
		const pokemonList = runtime.locator(`[data-entity-id="${pokemon.id}"][data-layout="row"]`);
		yield* pokemonList.waitFor({ state: "visible" });
		yield* workoutList
			.getByRole("button", { exact: true, name: "Expand 04 Composed Strength Workout" })
			.click();
		yield* expectRichEntities(showList, workoutList, pokemonList);
		expect(yield* runtime.locator("article").count).toBe(5);
		expect(
			yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(
				requirePresent(
					yield* pokemonList.getAttribute("data-view-context"),
					"Pokemon list view context is missing",
				),
			),
		).toEqual(expectedViewContext);
		expect(yield* runtime.locator("body").getAttribute("data-e2e-page")).toBe("stable");
		expect(yield* frame.evaluate((current, initial) => current === initial, iframe)).toBe(true);
		expect(yield* frame.count).toBe(1);
		expect(yield* runtime.locator("#app").count).toBe(1);
	}).pipe(PlaywrightSpawner.withBrowser),
);
