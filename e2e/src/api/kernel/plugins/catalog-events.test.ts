import { fixturePlugin } from "@ryot-io/fixture-plugin";
import { pluginClientCatalogRecipe } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";

import {
	createApiKey,
	createAuthenticatedClient,
	encodePluginSourceFiles,
	executeRyotQLRecipe,
	fixtureClientPluginPackage,
	installPrivatePluginPackage,
	installTestSupportSystemPlugin,
	listInstalledPlugins,
	literalSandboxSource,
	makeSession,
	openPluginCatalogEventsScoped,
	pollUntil,
	settledPrivateInstallation,
	testPluginManifest,
	updateFixtureClientPlugin,
} from "~/fixtures/kernel";
import { copyPersonal } from "~/fixtures/kernel/apps";
import { requirePresent } from "~/support/assertions";
import { afterAll, beforeAll, describe, expect, it, runPromise } from "~/support/effect-test";
import { startIsolatedHarness } from "~/support/isolated-harness";

let harness: undefined | Effect.Success<ReturnType<typeof startIsolatedHarness>>;
let target: Effect.Success<ReturnType<typeof startIsolatedHarness>>["target"];

const adminSession = () => makeSession(target);

const settledVersion = (client: Parameters<typeof executeRyotQLRecipe>[0]) =>
	pollUntil(
		"settled plugin installations",
		listInstalledPlugins(client, { includeHidden: true }).pipe(
			Effect.map((installations) =>
				installations.some(({ health }) => health === "installing") ? null : true,
			),
		),
	).pipe(
		Effect.andThen(executeRyotQLRecipe(client, pluginClientCatalogRecipe, {})),
		Effect.map(({ version }) => version),
	);

const fixtureCatalogEntry = (client: Parameters<typeof executeRyotQLRecipe>[0]) =>
	Effect.gen(function* () {
		const catalog = yield* executeRyotQLRecipe(client, pluginClientCatalogRecipe, {});
		return requirePresent(
			catalog.items.find((entry) => entry.scope === "user"),
			"Fixture client plugin was not listed in the client catalog",
		);
	});

beforeAll(() =>
	runPromise(
		Effect.gen(function* () {
			harness = yield* startIsolatedHarness("Plugin Catalog Events API");
			target = harness.target;
		}),
	),
);

afterAll(() => runPromise(harness?.stop ?? Effect.void));

describe("plugin catalog events", () => {
	it.live("streams isolated private changes, reconnect versions, and global reconciliation", () =>
		Effect.gen(function* () {
			const owner = yield* createAuthenticatedClient(target);
			const outsider = yield* createAuthenticatedClient(target);
			const ownerVersion = yield* settledVersion(owner.client);
			const outsiderVersion = yield* settledVersion(outsider.client);
			const ownerEvents = yield* openPluginCatalogEventsScoped(owner);
			const outsiderEvents = yield* openPluginCatalogEventsScoped(outsider);
			expect(yield* ownerEvents.waitForConnected()).toBe(ownerVersion);
			expect(yield* outsiderEvents.waitForConnected()).toBe(outsiderVersion);

			const variant = yield* randomUuid;
			const packageA = yield* fixtureClientPluginPackage("A", variant);
			const installed = yield* installPrivatePluginPackage({
				config: {},
				client: owner.client,
				pluginPackage: packageA,
			});
			yield* ownerEvents.waitForCatalogInvalidated();
			yield* outsiderEvents.assertNoInvalidation();

			const revisionA = yield* settledPrivateInstallation(owner.client, installed.id);
			expect(revisionA.health).toBe("ready");
			yield* ownerEvents.waitForCatalogInvalidated();
			yield* outsiderEvents.assertNoInvalidation();
			yield* ownerEvents.drainQueuedEvents();
			yield* outsiderEvents.drainQueuedEvents();

			const before = yield* fixtureCatalogEntry(owner.client);
			const copy = yield* copyPersonal(owner.client);
			const read = () => owner.client.call((api) => api.applications.arrangement(), copy.headers);
			const copied = yield* read();
			expect(copied.catalog.some((row) => row.installationId === installed.id)).toBe(true);

			expect(before).toMatchObject({
				sortOrder: 2,
				icon: "puzzle",
				name: fixturePlugin.metadata.name,
			});
			yield* updateFixtureClientPlugin(owner.client, "B", variant);
			yield* ownerEvents.waitForCatalogInvalidated();
			yield* outsiderEvents.assertNoInvalidation();
			const after = yield* fixtureCatalogEntry(owner.client);
			expect(after.contentHash).not.toBe(before.contentHash);
			const refreshed = yield* read();
			expect(refreshed.active).toEqual(copied.active);
			expect(refreshed.catalog.some((row) => row.installationId === installed.id)).toBe(true);

			yield* ownerEvents.drainQueuedEvents();
			const heldVersion = yield* settledVersion(owner.client);
			const current = yield* openPluginCatalogEventsScoped(owner);
			expect(yield* current.waitForConnected()).toBe(heldVersion);
			yield* current.close();
			yield* ownerEvents.close();
			yield* updateFixtureClientPlugin(owner.client, "B", `${variant}-missed`);
			const missedVersion = yield* settledVersion(owner.client);
			const reconnected = yield* openPluginCatalogEventsScoped(owner);
			const reconnectedVersion = yield* reconnected.waitForConnected();
			expect(reconnectedVersion).not.toBe(heldVersion);
			expect(reconnectedVersion).toBe(missedVersion);
			expect((yield* fixtureCatalogEntry(owner.client)).contentHash).not.toBe(after.contentHash);

			const pluginSlug = `e2e-catalog-system-${yield* randomUuid}`;
			const scriptSlug = `e2e-catalog-system-script-${yield* randomUuid}`;
			const entry = "backend/scripts/catalog-events.sandbox.ts";
			const name = "E2E catalog events system plugin";
			const manifest = testPluginManifest({
				pluginSlug,
				scripts: [
					{
						name,
						entry,
						capabilities: [],
						slug: scriptSlug,
						kind: "operation",
						requiredPluginConfigKeys: [],
					},
				],
			});
			const files = { [entry]: literalSandboxSource({ name, value: true, slug: scriptSlug }) };
			yield* installTestSupportSystemPlugin({
				target,
				manifest,
				files: encodePluginSourceFiles(files),
			});
			yield* reconnected.drainQueuedEvents();
			yield* outsiderEvents.drainQueuedEvents();
			yield* adminSession().adminCall((client) =>
				client.testSupport.reconcilePluginInstallations(),
			);
			yield* reconnected.waitForCatalogInvalidated();
			yield* outsiderEvents.waitForCatalogInvalidated();
		}),
	);

	it.live("serves a revision's client data immutably to users who can see the plugin", () =>
		Effect.gen(function* () {
			const owner = yield* createAuthenticatedClient(target);
			const outsider = yield* createAuthenticatedClient(target);
			const installed = yield* installPrivatePluginPackage({
				config: {},
				client: owner.client,
				pluginPackage: yield* fixtureClientPluginPackage("A", yield* randomUuid),
			});
			yield* settledPrivateInstallation(owner.client, installed.id);
			const { pluginId, contentHash } = yield* fixtureCatalogEntry(owner.client);
			const request = { params: { pluginId, contentHash, clientBuild: "e2e" } };

			const served = yield* owner.client.call((client) =>
				client.plugins.revisionClient({ ...request, responseMode: "response-only" }),
			);
			expect(served.status).toBe(200);
			expect(served.headers["cache-control"]).toBe("private, max-age=31536000, immutable");
			const revision = yield* owner.client.call((client) => client.plugins.revisionClient(request));
			expect(revision.assistantStarters).toBeNull();
			expect(Object.keys(revision.clientEntities ?? {}).sort()).toEqual(
				Object.keys(fixturePlugin.client.entities).sort(),
			);
			const hidden = yield* outsider.client.call((client) =>
				client.plugins.revisionClient({ ...request, responseMode: "response-only" }),
			);
			expect(hidden.status).toBe(404);
		}),
	);

	it.live("rejects an unauthenticated stream", () =>
		Effect.gen(function* () {
			const response = yield* makeSession(target).call((client) =>
				client.plugins.events({ responseMode: "response-only" }),
			);
			expect(response.status).toBe(401);
		}),
	);

	it.live("authenticates the event stream with an API key", () =>
		Effect.gen(function* () {
			const auth = yield* createAuthenticatedClient(target);
			const apiKey = yield* createApiKey(
				auth.sessionCookie,
				"E2E catalog events API key",
				target.apiUrl,
			);
			const events = yield* openPluginCatalogEventsScoped({
				client: makeSession(target, { "X-Api-Key": apiKey }),
			});
			yield* events.waitForConnected();
		}),
	);
});
