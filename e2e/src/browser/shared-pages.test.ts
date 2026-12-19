import {
	aggregate,
	column,
	document,
	field,
	groupAscending,
	inArray,
	literal,
	measure,
	table,
} from "@ryot-io/ryotql";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect, Option, Schema } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import {
	createAuthenticatedClient,
	createCollection,
	exportAndDownloadBackup,
	getApiClient,
	restoreBackup,
} from "~/fixtures/kernel";
import { manifestText } from "~/fixtures/kernel/manifest-text";
import {
	installPrivatePluginPackage,
	settledPrivateInstallation,
	uninstallPrivatePlugin,
} from "~/fixtures/kernel/private-plugin";
import { testPluginManifest } from "~/fixtures/kernel/test-plugin";
import { createBuiltinMediaLifecycleFixture } from "~/fixtures/plugins/media";
import { assertCompleted, assertPresent } from "~/support/assertions";
import { chooseMenuItem, signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";

const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

it.live("publishes a reviewed copy, recovers its link and invalidates an open visitor grant", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const collection = yield* createCollection(client, {
			description: "Owner only",
			name: "Books for a rainy weekend",
		});
		for (const [name, publishYear] of [
			["Piranesi", 2020],
			["The Left Hand of Darkness", 1969],
			["A Wizard of Earthsea", 1968],
			["The Dispossessed", 1974],
			["The Hobbit", 1937],
			["The Night Circus", 2011],
		] as const) {
			const { entityId } = yield* createBuiltinMediaLifecycleFixture(client, {
				name,
				properties: { publishYear, description: "Unpublished notes" },
			});
			yield* client.call((api) =>
				api.collections.createMembership({ payload: { entityId, collectionId: collection.id } }),
			);
		}
		const request = {
			details: true,
			images: false,
			source: { id: collection.id, kind: "collection" as const },
		};
		const staged = yield* client.call((api) => api.publishing.prepare({ payload: request }));
		expect(staged.content.items.length).toBe(6);
		expect(yield* encode(staged.content)).not.toContain("Unpublished notes");
		const browser = yield* Playwright.Browser;
		const owner = yield* browser.newPage({ permissions: ["clipboard-write"] });
		yield* signInThroughHostedOAuth(owner, email, password);
		yield* owner.goto(`${getFrontendUrl()}/e/${collection.id}`);
		yield* chooseMenuItem(owner.locator("iframe").contentFrame(), "More actions", "Share");
		yield* owner.getByRole("switch", { name: "Item details" }).click();
		yield* owner
			.getByLabel("Introduction")
			.fill("Six books to get lost in while the rain taps on the window.");
		yield* owner.getByRole("button", { name: "Add text" }).click();
		yield* owner.getByLabel("Heading", { exact: true }).fill("Where to start");
		yield* owner
			.getByLabel("Text", { exact: true })
			.fill("For a short read, start with Piranesi. Save the last chapter for a quiet morning.");
		yield* owner.getByRole("button", { name: "Visitor preview" }).click();
		yield* owner
			.getByRole("dialog")
			.getByText("Piranesi", { exact: true })
			.waitFor({ state: "visible" });
		yield* owner.getByRole("button", { name: "Create link" }).click();
		yield* owner.getByRole("button", { name: "Copy link" }).waitFor({ state: "visible" });
		yield* owner.reload();
		yield* owner.getByRole("button", { name: "Copy link" }).waitFor({ state: "visible" });
		const [summary] = yield* client.call((api) => api.publishing.pages());
		assertPresent(summary, "Missing shared page");
		const { url } = yield* client.call((api) =>
			api.publishing.copy({ payload: { page: summary.page } }),
		);
		yield* owner.getByRole("button", { exact: true, name: "Refresh" }).click();
		yield* owner.getByLabel("Introduction").fill("A revised list");
		yield* owner.getByRole("button", { name: "Visitor preview" }).click();
		yield* owner.getByRole("button", { name: "Compare with current page" }).click();
		const current = owner.getByRole("dialog", { name: "Current page" });
		yield* current.getByText("Piranesi", { exact: true }).waitFor({ state: "visible" });
		expect(yield* current.getByText("A revised list").count).toBe(0);
		yield* owner.reload();
		const anonymous = getApiClient();
		const link = { page: summary.page, token: new URL(url).hash.slice(1) };
		const grant = yield* anonymous.call((api) => api.visitors.exchange({ payload: link }));
		const copy = yield* anonymous.call((api) => api.visitors.read({ payload: grant }));
		expect(copy.items.map((item) => item.name)).toEqual(
			staged.content.items.map((item) => item.name),
		);
		expect(yield* encode(copy)).not.toContain(collection.id);
		const visitor = yield* browser.newPage();
		yield* visitor.goto(url);
		yield* visitor.getByText("Piranesi", { exact: true }).waitFor({ state: "visible" });
		yield* visitor.getByText("Where to start", { exact: true }).waitFor({ state: "attached" });
		expect(yield* visitor.evaluate(() => window.location.hash)).toBe("");
		yield* visitor.setViewportSize({ width: 390, height: 844 });
		yield* visitor.getByRole("button", { name: "Grid view" }).click();
		yield* visitor.getByRole("button", { name: "Original order" }).click();
		const search = visitor.getByPlaceholder("Search");
		yield* search.fill("piran");
		expect(yield* visitor.getByText("The Hobbit", { exact: true }).count).toBe(0);
		expect(yield* visitor.getByText("Where to start", { exact: true }).count).toBe(1);
		yield* visitor.getByText("Piranesi", { exact: true }).click();
		yield* visitor.getByRole("dialog").getByText("2020").waitFor({ state: "visible" });
		const item = copy.items.find((entry) => entry.name === "Piranesi");
		assertPresent(item, "Missing item");
		const direct = yield* browser.newPage();
		yield* direct.goto(`${url}.${item.key}`);
		yield* direct.getByRole("dialog").getByText("2020").waitFor({ state: "visible" });
		yield* owner.getByRole("button", { name: "Manage access" }).click();
		yield* owner.getByRole("switch", { name: "Publish on the web" }).click();
		yield* owner.getByLabel("Profile name").fill("rainy-days");
		yield* owner.getByRole("button", { name: "Publish on the web" }).click();
		yield* owner.getByRole("link", { name: "/@rainy-days" }).waitFor({ state: "visible" });
		const publicBrowser = yield* browser.newPage();
		yield* publicBrowser.goto(`${getFrontendUrl()}/@rainy-days`);
		yield* publicBrowser.getByText("Piranesi", { exact: true }).waitFor({ state: "visible" });
		yield* owner.getByRole("button", { name: "Manage access" }).click();
		yield* owner.getByRole("button", { name: "Remove public address" }).click();
		yield* owner.getByRole("dialog").waitFor({ state: "hidden" });
		const response = yield* publicBrowser.reload();
		expect(Option.getOrThrow(response).status()).toBe(404);
		yield* owner.getByRole("button", { name: "More actions" }).click();
		yield* owner.getByRole("menuitem", { name: "Revoke link" }).click();
		yield* owner.getByRole("alertdialog").getByRole("button", { name: "Revoke link" }).click();
		yield* owner.getByRole("button", { exact: true, name: "Share" }).waitFor({ state: "visible" });
		expect(
			yield* Effect.isFailure(
				anonymous.call((api) =>
					api.visitors.read({ payload: { ...grant, item: copy.items[0]?.key } }),
				),
			),
		).toBe(true);
		expect(
			yield* Effect.isFailure(anonymous.call((api) => api.visitors.read({ payload: grant }))),
		).toBe(true);
		expect(
			yield* Effect.isFailure(anonymous.call((api) => api.visitors.exchange({ payload: link }))),
		).toBe(true);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("isolates an approved private chart and keeps its table after uninstall", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const labels = ["North & south", "East < West"];
		const first = yield* createCollection(client, { name: "North & south" });
		yield* createCollection(client, { name: "East < West" });
		const entity = table("entity", "entry");
		const manifest = testPluginManifest({ pluginSlug: `private-plot-${yield* randomUuid}` });
		const installed = yield* installPrivatePluginPackage({
			client,
			config: {},
			pluginPackage: {
				files: {},
				manifest: {
					...manifest,
					queries: {
						directions: {
							kind: "document",
							title: "Count by direction",
							description: "Count the selected entries by name.",
							publishing: {
								arguments: {},
								output: "totals",
								category: "name",
								measure: "total",
								presentation: "series",
								label: manifestText("Directions"),
								plot: { emphasis: "last", marks: ["area", "line", "points"] },
							},
							document: document({
								totals: aggregate(entity, {
									limit: 20,
									orderBy: [groupAscending("name")],
									groupBy: [field("name", column(entity, "name"))],
									measures: [measure("total", { function: "count" })],
									where: inArray(
										column(entity, "name"),
										labels.map((name) => literal(name)),
									),
								}),
							}),
						},
					},
				},
			},
		});
		const installation = yield* settledPrivateInstallation(client, installed.id);
		expect(installation.health).toBe("ready");
		const options = yield* client.call((api) => api.publishing.dataset());
		const option = options.find((item) => item.dataset.query === "directions");
		assertPresent(option?.plot, "Missing private chart");
		const { plot, dataset } = option;
		const prepare = (revision: string) =>
			client.call((api) =>
				api.publishing.prepare({
					payload: {
						images: false,
						details: false,
						title: "Trip notes",
						source: { id: first.id, kind: "page" },
						sections: [
							{
								dataset,
								images: false,
								details: false,
								heading: "Directions",
								plot: { revision, design: plot.design },
							},
							{ images: false, details: false, heading: "Itinerary", body: "Sunday morning" },
						],
					},
				}),
			);
		expect(yield* Effect.isFailure(prepare("different"))).toBe(true);
		const preview = yield* prepare(plot.revision);
		const { url } = yield* client.call((api) =>
			api.publishing.publish({ payload: { preparation: preview.preparation } }),
		);
		const browser = yield* Playwright.Browser;
		const visitor = yield* browser.newPage();
		yield* visitor.goto(url);
		const frame = visitor.locator("iframe");
		expect(yield* frame.getAttribute("sandbox")).toBe("");
		const content = yield* frame.getAttribute("srcdoc");
		expect(content).not.toContain("Sunday morning");
		expect(content).not.toContain(plot.revision);
		expect(content).not.toContain("<script");
		expect(content).not.toContain(new URL(url).hash.slice(1));
		const drawing = frame.contentFrame();
		yield* drawing.locator("polyline").waitFor({ state: "attached" });
		expect(yield* drawing.getByRole("button").count).toBe(2);
		yield* drawing.getByRole("button").first().focus();
		expect(yield* drawing.locator("strong:visible").count).toBe(1);
		yield* visitor.getByRole("button", { exact: true, name: "Table" }).click();
		expect(yield* visitor.getByRole("row").count).toBe(2);
		yield* uninstallPrivatePlugin(client, installed.id, installed.activationId);
		const later = yield* browser.newPage();
		yield* later.goto(url);
		yield* later.getByText("North & south", { exact: true }).waitFor({ state: "visible" });
		expect(yield* later.locator("iframe").count).toBe(0);
		expect(yield* later.getByRole("row").count).toBe(2);
		const backup = yield* exportAndDownloadBackup(client);
		const other = yield* createAuthenticatedClient();
		assertCompleted((yield* restoreBackup(other.client, backup.bytes)).run, "Shared page restore");
		const [restored] = yield* other.client.call((api) => api.publishing.pages());
		assertPresent(restored, "Missing restored page");
		expect(restored).toMatchObject({ links: [], active: false, address: null, primary: false });
		const review = yield* other.client.call((api) =>
			api.publishing.review({ payload: { page: restored.page } }),
		);
		expect(review.content.sections?.[0]).toEqual({ heading: "Directions" });
		expect(review.content.items.map((row) => row.name)).toEqual(["East < West", "North & south"]);
	}).pipe(PlaywrightSpawner.withBrowser),
);
