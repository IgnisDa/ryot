import { aggregate, column, document, inArray, literal, measure, table } from "@ryot-io/ryotql";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect, Option } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import {
	createAuthenticatedClient,
	createCollection,
	createEntity,
	exportAndDownloadBackup,
	restoreBackup,
	uploadPermanentAsset,
} from "~/fixtures/kernel";
import { manifestText } from "~/fixtures/kernel/manifest-text";
import {
	installPrivatePluginPackage,
	settledPrivateInstallation,
	uninstallPrivatePlugin,
} from "~/fixtures/kernel/private-plugin";
import {
	collectionSection,
	openLink,
	pageOf,
	previewPage,
	publishDraft,
	readMainLink,
	readShared,
} from "~/fixtures/kernel/publishing";
import { testPluginManifest } from "~/fixtures/kernel/test-plugin";
import {
	createBuiltinMediaLifecycleFixture,
	findMediaEntitySchema,
} from "~/fixtures/plugins/media";
import { assertCompleted, assertPresent, requirePresent } from "~/support/assertions";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";

it.live("shares a collection with a link, edits the page, makes it public and takes it back", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const collection = yield* createCollection(client, {
			description: "Owner only",
			name: "Books for a rainy weekend",
		});
		for (const [name, publishYear] of [
			["Piranesi", 2020],
			["The Left Hand of Darkness", 1969],
			["The Hobbit", 1937],
		] as const) {
			const { entityId } = yield* createBuiltinMediaLifecycleFixture(client, {
				name,
				properties: { publishYear, description: "Unpublished notes" },
			});
			yield* client.call((api) =>
				api.collections.createMembership({ payload: { entityId, collectionId: collection.id } }),
			);
		}
		const browser = yield* Playwright.Browser;
		const owner = yield* browser.newPage({ permissions: ["clipboard-write"] });
		yield* signInThroughHostedOAuth(owner, email, password);
		yield* owner.goto(`${getFrontendUrl()}/e/${collection.id}`);
		yield* owner
			.locator("iframe")
			.contentFrame()
			.getByRole("button", { exact: true, name: "Share" })
			.click();
		const share = owner.getByRole("dialog");
		yield* share.getByText("Piranesi", { exact: true }).waitFor({ state: "visible" });
		yield* share.getByRole("button", { name: "Create link" }).click();
		yield* share.getByText("Your page is ready to share.").waitFor({ state: "visible" });
		const [summary] = yield* client.call((api) => api.publishing.pages());
		assertPresent(summary, "Missing shared page");
		const { page } = summary;
		const { url } = yield* readMainLink(client, page);

		const visitor = yield* browser.newPage();
		yield* visitor.goto(url);
		yield* visitor.getByText("Piranesi", { exact: true }).waitFor({ state: "visible" });
		expect(yield* visitor.evaluate(() => window.location.hash)).toBe("");
		expect(yield* visitor.getByText("Owner only").count).toBe(0);
		expect(yield* visitor.getByText("Unpublished notes").count).toBe(0);

		yield* share.getByRole("button", { name: "Customize page" }).click();
		const introduction = owner.getByRole("textbox", { name: "Introduction" });
		yield* introduction.fill("Three books to get lost in.");
		yield* owner.getByRole("button", { exact: true, name: "Add section" }).click();
		yield* owner.getByRole("dialog").getByRole("button", { exact: true, name: "Text" }).click();
		yield* owner.getByLabel("Heading").fill("Where to start");
		yield* owner.getByRole("textbox", { exact: true, name: "Text" }).fill("Start with Piranesi.");
		yield* owner.getByText("Saved", { exact: true }).waitFor({ state: "visible" });
		yield* owner.reload();
		yield* owner.getByText("Where to start").first().waitFor({ state: "visible" });
		expect(yield* introduction.inputValue()).toBe("Three books to get lost in.");
		yield* visitor.goto("about:blank");
		yield* visitor.goto(url);
		yield* visitor.getByText("Piranesi", { exact: true }).waitFor({ state: "visible" });
		expect(yield* visitor.getByText("Where to start").count).toBe(0);
		yield* owner.getByRole("button", { name: "Publish changes" }).click();
		yield* owner.getByText("Unpublished changes", { exact: true }).waitFor({ state: "hidden" });
		yield* visitor.goto("about:blank");
		yield* visitor.setViewportSize({ width: 390, height: 844 });
		yield* visitor.goto(url);
		yield* visitor.getByRole("heading", { name: "Where to start" }).waitFor({ state: "visible" });
		yield* visitor.getByText("Piranesi", { exact: true }).click();
		yield* visitor.getByRole("dialog").getByText("2020").waitFor({ state: "visible" });

		const grant = yield* openLink(page, url);
		const copy = yield* readShared(grant);
		const item = copy.sections
			.flatMap(({ items }) => items)
			.find(({ name }) => name === "Piranesi");
		assertPresent(item, "Missing item");
		const direct = yield* browser.newPage();
		yield* direct.goto(`${url}.${item.key}`);
		yield* direct.getByRole("dialog").getByText("2020").waitFor({ state: "visible" });

		yield* owner.getByRole("button", { name: /^Who can see it/ }).click();
		const access = owner.getByRole("dialog");
		yield* access.getByRole("radio", { name: "Everyone" }).click();
		yield* access.getByLabel("Your public name").fill("rainy-days");
		yield* access.getByRole("button", { name: "Let everyone see it" }).click();
		yield* access.getByRole("button", { name: "Change address" }).waitFor({ state: "visible" });
		const everyone = yield* browser.newPage();
		yield* everyone.goto(`${getFrontendUrl()}/@rainy-days`);
		yield* everyone.getByText("Piranesi", { exact: true }).waitFor({ state: "visible" });
		yield* access.getByRole("radio", { name: "Anyone with the link" }).click();
		yield* access.getByRole("button", { name: "Change address" }).waitFor({ state: "hidden" });
		const response = yield* everyone.reload();
		expect(Option.getOrThrow(response).status()).toBe(404);
		yield* readShared(grant);

		yield* access.getByRole("radio", { name: "Only me" }).click();
		yield* owner.getByRole("alertdialog").getByRole("button", { name: "Make private" }).click();
		yield* owner.getByRole("button", { name: "Create link" }).waitFor({ state: "visible" });
		expect(yield* Effect.isFailure(readShared(grant))).toBe(true);
		expect(yield* Effect.isFailure(openLink(page, url))).toBe(true);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("keeps published private numbers after their plugin is gone", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const labels = ["North & south", "East < West"];
		for (const name of labels) {
			yield* createCollection(client, { name });
		}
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
								kind: "totals",
								label: manifestText("Directions"),
								measures: [
									{ key: "total", output: "totals", label: manifestText("Directions planned") },
								],
							},
							document: document({
								totals: aggregate(entity, {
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
		const { numbers } = yield* client.call((api) => api.publishing.sources());
		const option = numbers.find(({ query }) => query.query === "directions");
		assertPresent(option, "Missing private numbers");
		const draft = pageOf(
			[
				{
					kind: "numbers",
					id: "directions",
					keepUpdated: false,
					query: option.query,
					heading: "Directions",
					arguments: option.arguments,
				},
				{ kind: "text", id: "itinerary", heading: "Itinerary", body: "Sunday morning" },
			],
			{ title: "Trip notes" },
		);
		const { page } = yield* publishDraft(client, draft);
		const { url } = yield* readMainLink(client, page);
		const browser = yield* Playwright.Browser;
		const readNumbers = Effect.gen(function* () {
			const visitor = yield* browser.newPage();
			yield* visitor.goto(url);
			yield* visitor.getByText("Sunday morning").waitFor({ state: "visible" });
			yield* visitor.getByText("Directions planned").waitFor({ state: "visible" });
			expect(yield* visitor.getByText("2", { exact: true }).count).toBe(1);
		});
		yield* readNumbers;
		yield* uninstallPrivatePlugin(client, installed.id, installed.activationId);
		yield* readNumbers;
		expect((yield* previewPage(client, draft)).sections[0]?.state).toBe("missing");
		const backup = yield* exportAndDownloadBackup(client);
		const other = yield* createAuthenticatedClient();
		assertCompleted((yield* restoreBackup(other.client, backup.bytes)).run, "Shared page restore");
		const [restored] = yield* other.client.call((api) => api.publishing.pages());
		assertPresent(restored, "Missing restored page");
		expect(restored).toMatchObject({ links: [], draft: true, address: null, audience: "private" });
		const owned = yield* other.client.call((api) =>
			api.publishing.page({ params: { page: restored.page } }),
		);
		expect(owned.draft).toEqual(draft);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("scrolls a long shelf without widening the page a visitor opens", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const collection = yield* createCollection(client);
		const { schema } = yield* findMediaEntitySchema(client, "movie");
		const cover = yield* uploadPermanentAsset(client, {
			fileName: "cover.png",
			contentType: "image/png",
			body: Buffer.from(
				"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
				"base64",
			),
		});
		for (let index = 0; index < 12; index += 1) {
			const { id } = yield* createEntity(client, {
				name: `Film ${index}`,
				entitySchema: schema.reference,
				properties: { publishYear: 1990, images: [{ ...cover, purpose: "cover" }] },
			});
			yield* client.call((api) =>
				api.collections.createMembership({
					payload: { entityId: id, collectionId: collection.id },
				}),
			);
		}
		const shelf = collectionSection(collection.id, { show: "shelf", heading: "Films" });
		const { sections } = yield* previewPage(client, pageOf([shelf]));
		const year = requirePresent(
			sections[0]?.fields.find(({ id }) => id.includes("publishYear")),
			"Missing publish year",
		);
		const { page: id } = yield* publishDraft(
			client,
			pageOf([{ ...shelf, include: ["photo", year.id] }]),
		);
		const { url } = yield* readMainLink(client, id);

		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage();
		for (const viewport of [
			{ width: 1280, height: 800 },
			{ width: 390, height: 844 },
		]) {
			yield* page.setViewportSize(viewport);
			yield* page.goto(url);
			const scroller = page.getByRole("list", { exact: true, name: "Films" });
			yield* scroller.getByText("1990").first().waitFor();
			expect(
				yield* scroller.evaluate(({ scrollWidth, clientWidth }) => scrollWidth > clientWidth),
			).toBe(true);
			expect(yield* page.evaluate(() => window.document.documentElement.scrollWidth)).toBe(
				viewport.width,
			);
		}
	}).pipe(PlaywrightSpawner.withBrowser),
);
