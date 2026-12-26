import { pluginExportFileName } from "@ryot-io/contract/modules/plugins/contract";
import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import { readPluginArchive, writePluginArchive } from "@ryot-io/plugin-archive";
import { PLUGIN_SOURCE_MANIFEST_ENTRY } from "@ryot-io/plugin-archive/source";
import { Effect, Fiber, FileSystem, Option, Stream } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import {
	createAuthenticatedClient,
	installPrivatePlugin,
	invokePrivatePluginOperation,
	listNamespaceInstallations,
	makeSession,
	pollUntil,
	PRIVATE_PLUGIN_CONFIG_KEY,
	privatePluginPackage,
	pushedPluginPackageId,
	uploadPrivatePluginPackage,
} from "~/fixtures/kernel";
import { type PluginPackageInput, pluginSourceTree } from "~/fixtures/kernel/compiled-package";
import { manifestText } from "~/fixtures/kernel/manifest-text";
import { signInThroughHostedOAuth } from "~/support/browser";
import { assert, expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";

const wizard = (page: Playwright.Page) => page.getByRole("dialog");

const pluginCard = (page: Playwright.Page, packageId: string) =>
	page.locator("details").filter({ hasText: packageId }).first();

const chooseArchive = (
	page: Playwright.Page,
	pluginPackage: PluginPackageInput,
	reviewed: string,
) =>
	Effect.gen(function* () {
		const archive = writePluginArchive({
			source: pluginSourceTree(pluginPackage),
			ryotRelease: pluginPackage.manifest.ryotRelease,
		});
		const chooser = yield* page
			.eventStream("filechooser")
			.pipe(Stream.runHead, Effect.forkChild({ startImmediately: true }));
		yield* wizard(page).getByRole("button", { name: "Choose a file for Plugin archive" }).click();
		const picked = Option.getOrThrow(yield* Fiber.join(chooser));
		yield* picked.setFiles({
			name: "plugin.zip",
			mimeType: "application/zip",
			buffer: Buffer.from(archive),
		});
		yield* wizard(page).getByText("plugin.zip").waitFor({ state: "visible" });
		yield* wizard(page).getByLabel("Uploading Plugin archive").waitFor({ state: "hidden" });
		yield* wizard(page).getByRole("button", { name: "Continue" }).click();
		yield* wizard(page).getByText("Only install plugins you trust").waitFor();
		yield* wizard(page).getByText(reviewed).waitFor();
		expect(yield* wizard(page).getByRole("button", { name: "Continue" }).isDisabled()).toBe(true);
		yield* wizard(page)
			.getByLabel("I understand these risks and trust this plugin's publisher.")
			.check();
		yield* wizard(page).getByRole("button", { name: "Continue" }).click();
	});

it.live(
	"installs a private plugin archive with initial configuration, then updates and removes it",
	() =>
		Effect.gen(function* () {
			const owner = yield* createAuthenticatedClient();
			const browser = yield* Playwright.Browser;
			const page = yield* browser.newPage({ viewport: { width: 1280, height: 800 } });
			yield* signInThroughHostedOAuth(page, owner.email, owner.password);
			yield* page.goto(`${getFrontendUrl()}/settings/plugins`);
			yield* page.getByRole("heading", { level: 1, name: "Plugins" }).waitFor();

			const plugin = privatePluginPackage();
			const packageId = plugin.manifest.metadata.packageId;
			yield* page.getByRole("button", { name: "Install plugin" }).click();
			yield* chooseArchive(page, plugin, "Reads its configuration");
			yield* wizard(page).getByRole("button", { name: "Install plugin" }).click();
			yield* wizard(page).getByText("Greeting is required").waitFor();
			yield* wizard(page).getByLabel("Greeting").fill("hello");
			yield* wizard(page).getByLabel("API token").fill("token-alpha");
			yield* wizard(page).getByRole("button", { name: "Install plugin" }).click();
			yield* page
				.getByText("Plugin installed. It finishes setting up in the background.")
				.waitFor();
			yield* wizard(page).waitFor({ state: "hidden" });

			const installed = yield* pollUntil(
				`private plugin ${packageId} ready`,
				listNamespaceInstallations(owner.client).pipe(
					Effect.map(
						(items) =>
							items.find((item) => item.packageId === packageId && item.health === "ready") ?? null,
					),
				),
			);
			const operation = {
				packageId,
				prefix: "run",
				client: owner.client,
				operationSlug: plugin.operationSlug,
			};
			expect((yield* invokePrivatePluginOperation(operation)).result).toEqual({
				label: "run:hello",
			});

			yield* page.getByRole("button", { name: "Refresh" }).click();
			yield* pluginCard(page, packageId).locator("summary").first().click();
			yield* page.getByText("Leave blank to keep the current value.").waitFor();
			yield* page.getByLabel("Greeting").fill("bonjour");
			yield* page.getByRole("button", { name: "Save configuration" }).click();
			yield* page.getByText("Configuration saved.").waitFor();
			expect((yield* invokePrivatePluginOperation(operation)).result).toEqual({
				label: "run:bonjour",
			});

			yield* page.getByRole("button", { exact: true, name: "Update" }).click();
			yield* chooseArchive(
				page,
				privatePluginPackage({ packageId, transform: "value.toUpperCase()" }),
				"Nothing here needs your approval.",
			);
			yield* wizard(page).getByRole("button", { name: "Update plugin" }).click();
			yield* page.getByText("Plugin updated.").waitFor();
			yield* pollUntil(
				"updated private plugin operation",
				invokePrivatePluginOperation(operation).pipe(
					Effect.map(({ result }) =>
						JSON.stringify(result) === JSON.stringify({ label: "run:BONJOUR" }) ? true : null,
					),
					Effect.orElseSucceed(() => null),
				),
			);

			yield* page.getByRole("button", { name: "Uninstall" }).click();
			yield* page.getByRole("button", { name: "Uninstall plugin" }).click();
			yield* page.getByText("Plugin uninstalled.").waitFor();
			yield* pluginCard(page, packageId).waitFor({ state: "detached" });
			expect(
				(yield* listNamespaceInstallations(owner.client)).some(({ id }) => id === installed.id),
			).toBe(false);
		}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("approves a plugin an API key pushed, after reviewing the sites it contacts", () =>
	Effect.gen(function* () {
		const owner = yield* createAuthenticatedClient();
		const { key } = yield* owner.client.call((c) =>
			c.account.createApiKey({
				payload: { name: "Push", expiresInDays: null, writeAccess: "unattended" },
			}),
		);
		const plugin = privatePluginPackage({
			packageId: pushedPluginPackageId(),
			httpOrigins: ["https://api.example.com"],
			configSchema: {
				unknownKeys: "strict",
				fields: {
					[PRIVATE_PLUGIN_CONFIG_KEY]: {
						type: "string",
						label: manifestText("Greeting"),
						description: "Value returned by the private plugin operation",
					},
				},
			},
		});
		const packageId = plugin.manifest.metadata.packageId;
		const uploadToken = yield* uploadPrivatePluginPackage(owner.client, plugin);
		const pushed = yield* makeSession(owner.client.target, { "X-Api-Key": key }).call((c) =>
			c.plugins.push({ payload: { uploadToken } }),
		);
		expect(pushed.status).toBe("pending");

		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 800 } });
		yield* signInThroughHostedOAuth(page, owner.email, owner.password);
		yield* page.goto(`${getFrontendUrl()}/settings/plugins`);
		const pending = page.locator('section:has(> h2:text-is("Waiting for approval"))');
		yield* pending.getByText("api.example.com").waitFor();
		yield* pending.getByText("Reads its configuration").waitFor();
		yield* pending.getByRole("button", { name: "Approve" }).click();
		yield* page.getByText("Changes approved.").waitFor();
		yield* pending.waitFor({ state: "detached" });
		yield* pluginCard(page, packageId).waitFor();
		expect(
			(yield* listNamespaceInstallations(owner.client)).some(
				(installation) => installation.packageId === packageId,
			),
		).toBe(true);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("exports a private plugin's source archive and shows its source from its card", () =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const owner = yield* createAuthenticatedClient();
		const plugin = yield* installPrivatePlugin({
			client: owner.client,
			config: { [PRIVATE_PLUGIN_CONFIG_KEY]: "hello" },
		});
		const packageId = plugin.manifest.metadata.packageId;

		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 800 } });
		yield* signInThroughHostedOAuth(page, owner.email, owner.password);
		yield* page.goto(`${getFrontendUrl()}/settings/plugins`);
		yield* pluginCard(page, packageId).locator("summary").first().click();
		const download = yield* page
			.eventStream("download")
			.pipe(Stream.runHead, Effect.forkChild({ startImmediately: true }));
		yield* page.getByRole("button", { exact: true, name: "Export" }).click();
		const saved = Option.getOrThrow(yield* Fiber.join(download));
		expect(saved.suggestedFilename()).toBe(pluginExportFileName(packageId));
		const path = Option.getOrThrow(yield* saved.path);
		assert(path !== null);
		const archive = yield* readPluginArchive(yield* fs.readFile(path), WORKSPACE_VERSION);
		expect(archive.cache).toBeUndefined();
		expect(archive.source[PLUGIN_SOURCE_MANIFEST_ENTRY]).toBeDefined();

		yield* page.getByRole("button", { name: "View source of" }).click();
		yield* wizard(page)
			.getByRole("button", { exact: true, name: PLUGIN_SOURCE_MANIFEST_ENTRY })
			.click();
		yield* wizard(page).locator("code").filter({ hasText: packageId }).waitFor();
	}).pipe(PlaywrightSpawner.withBrowser),
);
