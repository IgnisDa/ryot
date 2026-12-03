import { anyOf } from "@ryot-app/testing/matchers";
import { randomUuid } from "@ryot-app/testing/random";
import { webRequest } from "@ryot-app/testing/web-request";
import { Effect } from "effect";

import {
	createAuthenticatedClient,
	createPluginSavedView,
	createSavedView,
	findSavedViewById,
	getSavedView,
	prepareClientPage,
} from "~/fixtures/kernel";
import { compilePluginPackage } from "~/fixtures/kernel/compiled-package";
import { getApiClient } from "~/fixtures/kernel/contract-client";
import { literalSandboxSource } from "~/fixtures/kernel/sandbox-source";
import {
	encodePluginSourceFiles,
	installTestSupportSystemPlugin,
	testPluginManifest,
	testPluginPackageId,
	testPluginSavedViews,
} from "~/fixtures/kernel/test-plugin";
import { expect, it } from "~/support/effect-test";
import { getApiUrl } from "~/support/harness-target";
import { runFileOnIsolatedServer } from "~/support/isolated-harness";

runFileOnIsolatedServer("Compiled Package");

it.live("installs a system built-in view whose slug matches another user's custom view", () =>
	Effect.gen(function* () {
		const owner = yield* createAuthenticatedClient();
		const view = yield* createSavedView(owner.client, { name: `Collision ${yield* randomUuid}` });
		const custom = yield* findSavedViewById(owner.client, view.id);
		const installed = yield* Effect.acquireRelease(
			installTestSupportSystemPlugin({
				files: {},
				manifest: testPluginManifest({
					packageId: testPluginPackageId(),
					pluginSlug: `e2e-collision-${yield* randomUuid}`,
					...testPluginSavedViews({ slug: custom.slug }),
				}),
			}),
			({ pluginId, activationId }) =>
				getApiClient()
					.adminCall((c) =>
						c.testSupport.uninstallSystemPlugin({ params: { pluginId, activationId } }),
					)
					.pipe(Effect.orDie),
		);
		expect((yield* getSavedView(owner.client, custom.reference)).id).toBe(custom.id);
		expect(installed.activePluginRevisionId).toEqual<unknown>(anyOf(String));
	}),
);

it.live(
	"compiles and installs synthetic backend and client sources without server compilation",
	() =>
		Effect.gen(function* () {
			const pluginSlug = `e2e-compiled-package-${yield* randomUuid}`;
			const scriptSlug = `${pluginSlug}.fixture`;
			const entry = "backend/scripts/fixture.sandbox.ts";
			const manifest = testPluginManifest({
				pluginSlug: pluginSlug,
				scripts: [
					{
						entry,
						capabilities: [],
						slug: scriptSlug,
						kind: "operation",
						requiredPluginConfigKeys: [],
						name: "Compiled package fixture",
					},
				],
				clientDefinition: {
					apiVersion: 1,
					homeView: null,
					exports: {
						"fixture-page": {
							kind: "page",
							entry: "client/page.tsx",
							settingsSchema: { fields: {} },
							automaticEntityPresentations: false,
						},
					},
				},
			});
			const files = encodePluginSourceFiles({
				"client/page.tsx": "export default function Page() { return <h1>Offline page</h1>; }",
				[entry]: literalSandboxSource({
					value: "ready",
					slug: scriptSlug,
					name: "Compiled package fixture",
				}),
			});
			const pluginPackage = yield* compilePluginPackage({ files, manifest });

			expect(pluginPackage.compiledScripts).toHaveLength(1);
			expect(pluginPackage.compiledScripts[0]).toMatchObject({ entry, format: 1 });
			expect(pluginPackage.compiledScripts[0]?.javascript).toContain("ready");
			expect(pluginPackage.compiledClient?.files.map(({ name }) => name)).toContain("module.js");
			expect(pluginPackage.compiledClient?.files.map(({ name }) => name)).toContain("module.css");

			const installed = yield* installTestSupportSystemPlugin(pluginPackage);
			let active = true;
			yield* Effect.addFinalizer(() =>
				active
					? getApiClient()
							.adminCall((c) =>
								c.testSupport.uninstallSystemPlugin({
									params: { pluginId: installed.pluginId, activationId: installed.activationId },
								}),
							)
							.pipe(Effect.ignore)
					: Effect.void,
			);
			expect(installed.scripts).toHaveLength(1);
			const artifactHash = pluginPackage.compiledClient?.hash;
			expect(artifactHash).toMatch(/^[a-f0-9]{64}$/);
			if (!artifactHash) {
				throw new Error("Compiled client artifact is missing");
			}
			const apiUrl = getApiUrl();
			const { client } = yield* createAuthenticatedClient();
			const view = yield* createPluginSavedView(
				client,
				{ kind: "plugin", exportName: "fixture-page", pluginId: installed.pluginId },
				{},
			);
			const page = yield* prepareClientPage(client, view.reference);
			const document = yield* client.call((contract) =>
				contract.pages.document({ payload: { identity: page.identity } }),
			);
			const assetPath = document.modulepreloads.find((url) =>
				new RegExp(`^/api/page-bundles/${artifactHash}/[A-Za-z0-9_-]{43}/module\\.js$`).test(url),
			);
			expect(assetPath).toBeDefined();
			if (!assetPath) {
				throw new Error("Installed system plugin asset URL is missing");
			}
			const assetResponse = yield* webRequest(new URL(assetPath, `${apiUrl}/`));
			expect(assetResponse.status).toBe(200);
			expect(assetResponse.headers.get("cache-control")).toBe(
				"private, max-age=31536000, immutable",
			);
			const publicResponse = yield* webRequest(
				new URL(`/api/page-bundles/${artifactHash}/public/module.js`, `${apiUrl}/`),
			);
			expect(publicResponse.status).toBe(404);
			const removed = yield* getApiClient().adminCall((c) =>
				c.testSupport.uninstallSystemPlugin({
					params: { pluginId: installed.pluginId, activationId: installed.activationId },
				}),
			);
			expect(removed.pluginId).toBe(installed.pluginId);
			active = false;
		}),
);
