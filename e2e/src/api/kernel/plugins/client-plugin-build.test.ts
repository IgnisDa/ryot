import { pluginClientCatalogRecipe } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { Effect } from "effect";

import {
	createAuthenticatedClient,
	executeRyotQLRecipe,
	fixtureClientPluginPackage,
	installPrivatePluginPackage,
	listAdminSandboxScripts,
	settledPrivateInstallation,
} from "~/fixtures/kernel";
import { describe, expect, it } from "~/support/effect-test";

const uniquePluginName = (purpose: string) => `e2e-client-${purpose}-${crypto.randomUUID()}`;

describe("private client plugin builds", () => {
	it.live(
		"installs the backend scripts and client the server builds from the uploaded source",
		() =>
			Effect.gen(function* () {
				const { client } = yield* createAuthenticatedClient();
				const pluginPackage = yield* fixtureClientPluginPackage("A", "", uniquePluginName("build"));
				const { packageId } = pluginPackage.manifest.metadata;

				const installed = yield* installPrivatePluginPackage({ client, config: {}, pluginPackage });
				const installation = yield* settledPrivateInstallation(client, installed.id);

				expect(installation).toMatchObject({ packageId, health: "ready", isHidden: false });
				expect(installation.contentHash).toMatch(/^[0-9a-f]{64}$/);
				expect(
					(yield* listAdminSandboxScripts(installation.activeRevisionId)).length,
				).toBeGreaterThan(0);
				const catalog = yield* executeRyotQLRecipe(client, pluginClientCatalogRecipe, {});
				expect(catalog.items.filter((entry) => entry.packageId === packageId)).toMatchObject([
					{ contentHash: installation.contentHash },
				]);
			}),
	);
});
