import { entityDefinitionsRecipe } from "@ryot-io/ryotql-recipes/definitions";
import { startFakeHttpServerScoped } from "@ryot-io/testing/fake-http-server";
import { objectContaining } from "@ryot-io/testing/matchers";
import { Deferred, Effect, Fiber } from "effect";

import {
	createAuthenticatedClient,
	executeRyotQLRecipe,
	getApiClient,
	installNamespacePackage,
	installTestSupportSystemPlugin,
	invokeNamespaceOperation,
	invokeRetainedWriter,
	listAdminSandboxScripts,
	namespaceBottlesRecipe,
	namespaceInstallation,
	pluginNamespacePackages,
	updateNamespacePackage,
	updateTestSupportSystemPlugin,
} from "~/fixtures/kernel";
import { compilePluginPackage } from "~/fixtures/kernel/compiled-package";
import { reviewedApproval } from "~/fixtures/kernel/plugin-approval";
import { uploadPrivatePluginPackage } from "~/fixtures/kernel/temporary-archive";
import { assertTaggedError, requirePresent } from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";
import { runFileOnIsolatedServer } from "~/support/isolated-harness";

runFileOnIsolatedServer("Plugin Revision Scopes");

describe("plugin revision scopes", () => {
	it.live(
		"lets an admitted old script finish after an additive update with its exact script and configuration",
		() =>
			Effect.gen(function* () {
				const { client } = yield* createAuthenticatedClient();
				const entered = yield* Deferred.make<void>();
				const release = yield* Deferred.make<void>();
				const upstream = yield* startFakeHttpServerScoped(() =>
					Effect.gen(function* () {
						yield* Deferred.succeed(entered, undefined);
						yield* Deferred.await(release);
						return Response.json({ ok: true });
					}),
				);
				yield* Effect.addFinalizer(() => Deferred.succeed(release, undefined));
				const packages = pluginNamespacePackages({ httpOrigins: [new URL(upstream.url).origin] });
				const a = yield* installNamespacePackage(client, packages.a, { writerMarker: "before" });
				const script = requirePresent(
					(yield* listAdminSandboxScripts(a.installation.activeRevisionId)).find(
						({ slug }) => slug === "retained-writer",
					),
					"Pinned retained writer missing",
				);
				const uploadToken = yield* uploadPrivatePluginPackage(
					client,
					yield* compilePluginPackage(packages.a2),
				);
				const approved = yield* client.call((contract) =>
					reviewedApproval(contract, { uploadToken, installationId: a.id }),
				);
				// The admitted script's held request times out, so only the update, reusing the
				// inspection's build, may run while it waits.
				const admitted = yield* Effect.forkChild(
					invokeRetainedWriter(client, a.installation.packageId, upstream.url),
				);
				yield* Deferred.await(entered);
				const updated = yield* client.call((contract) =>
					contract.plugins.update({
						params: { installationId: a.id },
						payload: {
							approved,
							uploadToken,
							config: { writerMarker: "after" },
							contentHash: a.installation.contentHash,
						},
					}),
				);
				expect(updated.status).toBe("active");
				yield* Deferred.succeed(release, undefined);
				expect((yield* Fiber.join(admitted)).result).toEqual<unknown>({
					label: "A1",
					scriptId: script.id,
					config: objectContaining({ writerMarker: "before" }),
				});
				const bottles = yield* executeRyotQLRecipe(
					client,
					namespaceBottlesRecipe({ reference: { kind: "local", pluginId: a.pluginId } }),
					{},
				);
				expect(bottles.filter(({ name }) => name === "A1 retained bottle")).toEqual<unknown>([
					objectContaining({ properties: { strength: "forty" } }),
				]);
				expect((yield* invokeNamespaceOperation(client, a.installation.packageId)).result).toEqual({
					label: "A2",
				});
			}),
	);
	it.live("updates only the private owner's revision and rejects a new stale UI invocation", () =>
		Effect.gen(function* () {
			const alice = yield* createAuthenticatedClient();
			const bob = yield* createAuthenticatedClient();
			const packages = pluginNamespacePackages();
			const a = yield* installNamespacePackage(alice.client, packages.a);
			const b = yield* installNamespacePackage(bob.client, packages.a);
			expect(a.pluginId).not.toBe(b.pluginId);
			yield* updateNamespacePackage(alice.client, a, packages.a2);
			const updated = yield* namespaceInstallation(alice.client, a.pluginId);
			expect(updated.contentHash).not.toBe(a.installation.contentHash);
			expect((yield* namespaceInstallation(bob.client, b.pluginId)).contentHash).toBe(
				b.installation.contentHash,
			);
			expect(
				(yield* invokeNamespaceOperation(alice.client, a.installation.packageId)).result,
			).toEqual({ label: "A2" });
			expect(
				(yield* invokeNamespaceOperation(bob.client, b.installation.packageId)).result,
			).toEqual({ label: "A1" });
			const stale = yield* Effect.flip(
				invokeNamespaceOperation(
					alice.client,
					a.installation.packageId,
					{},
					a.installation.contentHash,
				),
			);
			assertTaggedError(stale, "PluginConflictError");
			expect(stale.reason).toEqual({ pluginId: a.pluginId, code: "source-revision-stale" });
			const aliceRows = yield* executeRyotQLRecipe(
				alice.client,
				namespaceBottlesRecipe({
					reference: {
						scope: "user",
						kind: "package",
						packageId: packages.a.manifest.metadata.packageId,
					},
				}),
				{},
			);
			const bobRows = yield* executeRyotQLRecipe(
				bob.client,
				namespaceBottlesRecipe({
					reference: {
						scope: "user",
						kind: "package",
						packageId: packages.a.manifest.metadata.packageId,
					},
				}),
				{},
			);
			expect(aliceRows.map(({ owner }) => owner)).toEqual([a.pluginId]);
			expect(bobRows.map(({ owner }) => owner)).toEqual([b.pluginId]);
			expect(aliceRows[0]?.id).not.toBe(bobRows[0]?.id);
			const aliceDefinitions = yield* executeRyotQLRecipe(
				alice.client,
				entityDefinitionsRecipe,
				{},
				{ pages: { entities: { limit: 100 } } },
			);
			const bobDefinitions = yield* executeRyotQLRecipe(
				bob.client,
				entityDefinitionsRecipe,
				{},
				{ pages: { entities: { limit: 100 } } },
			);
			const aliceBottle = requirePresent(
				aliceDefinitions.items.find(
					({ slug, pluginId }) => pluginId === a.pluginId && slug === "bottle",
				),
				"Alice bottle definition missing",
			);
			const bobBottle = requirePresent(
				bobDefinitions.items.find(
					({ slug, pluginId }) => pluginId === b.pluginId && slug === "bottle",
				),
				"Bob bottle definition missing",
			);
			expect(aliceBottle.propertiesSchema.fields.finish).toMatchObject({ type: "string" });
			expect(bobBottle.propertiesSchema.fields.finish).toBeUndefined();
		}),
	);

	it.live(
		"uses one system revision for all installations and requires exact update expectations",
		() =>
			Effect.gen(function* () {
				const alice = yield* createAuthenticatedClient();
				const bob = yield* createAuthenticatedClient();
				const packages = pluginNamespacePackages();
				const system = yield* installTestSupportSystemPlugin(packages.a);
				let activationId = system.activationId;
				yield* Effect.addFinalizer(() =>
					getApiClient()
						.adminCall((contract) =>
							contract.testSupport.uninstallSystemPlugin({
								params: { activationId, pluginId: system.pluginId },
							}),
						)
						.pipe(Effect.ignore),
				);
				yield* getApiClient().adminCall((contract) =>
					contract.testSupport.reconcilePluginInstallations(),
				);
				const original = yield* namespaceInstallation(alice.client, system.pluginId);
				const updated = yield* updateTestSupportSystemPlugin({
					...packages.a2,
					pluginId: system.pluginId,
					contentHash: original.contentHash,
				});
				activationId = updated.activationId;
				for (const owner of [alice.client, bob.client]) {
					expect(
						(yield* invokeNamespaceOperation(owner, packages.a.manifest.metadata.packageId)).result,
					).toEqual({ label: "A2" });
				}
				const duplicate = yield* Effect.flip(installTestSupportSystemPlugin(packages.a2));
				assertTaggedError(duplicate, "PluginConflictError");
				expect(duplicate.reason.code).toBe("already-installed");
				const stale = yield* Effect.flip(
					updateTestSupportSystemPlugin({
						...packages.a,
						pluginId: system.pluginId,
						contentHash: original.contentHash,
					}),
				);
				assertTaggedError(stale, "PluginConflictError");
				expect(stale.reason.code).toBe("source-revision-stale");
			}),
	);
});
