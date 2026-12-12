import { providerOperationScriptSlug } from "@ryot-io/contract/modules/plugins/provider-inputs";
import { EntityId, EventSchemaSlug, PluginId } from "@ryot-io/contract/schema/brands";
import { manifestCatalogs } from "@ryot-io/contract/testing";
import { entityDefinitionsRecipe } from "@ryot-io/ryotql-recipes/definitions";
import { pluginInstallationsRecipe } from "@ryot-io/ryotql-recipes/plugin-installations";
import { anyOf } from "@ryot-io/testing/matchers";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect, Schema } from "effect";

import type { Client, TestPluginScript } from "~/fixtures/kernel";
import {
	adminSystemPluginsRecipe,
	collectRyotQLRecipeItems,
	createAuthenticatedClient,
	enqueueProviderEntityImport,
	enqueueSandboxScript,
	fakeProviderDetailsResult,
	fakeProviderSearchResult,
	getApiClient,
	installPrivatePluginPackage,
	installTestPluginBundle,
	installTestSupportSystemPlugin,
	listAdminSandboxScripts,
	listAdminSystemPlugins,
	pollProviderEntityImportResult,
	pollUntil,
	providerSandboxScript,
	providerSandboxSource,
	reinstallTestPluginScript,
	searchProviderEntities,
	testPluginManifest,
	uninstallTestPlugin,
	waitForEventWithSchema,
} from "~/fixtures/kernel";
import { manifestEnglish, manifestText } from "~/fixtures/kernel/manifest-text";
import {
	assertCompleted,
	assertPresent,
	assertTaggedError,
	requireObjectRecord,
} from "~/support/assertions";
import { assert, describe, expect, it } from "~/support/effect-test";
import { runFileOnIsolatedServer } from "~/support/isolated-harness";

runFileOnIsolatedServer("Plugins");

type PluginScript = TestPluginScript & { readonly entry: string };

const listEntities = (client: Client) =>
	collectRyotQLRecipeItems(client, entityDefinitionsRecipe, {}, "entities");

const listPlugins = (client: Client) =>
	collectRyotQLRecipeItems(client, pluginInstallationsRecipe, {}, "installations");

const uninstallSystemPlugin = (pluginId: PluginId, activationId: string) =>
	getApiClient().adminCall((c) =>
		c.testSupport.uninstallSystemPlugin({ params: { pluginId, activationId } }),
	);

describe("plugins", () => {
	it.live(
		"replays a committed uninstall and refuses it once a replacement exists under the same package identity",
		() =>
			Effect.gen(function* () {
				const pluginSlug = `e2e-uninstall-retry-${yield* randomUuid}`;
				const pluginPackage = {
					files: {},
					manifest: testPluginManifest({ pluginSlug, entitySchemas: [] }),
				};
				const first = yield* installTestSupportSystemPlugin(pluginPackage);
				let current = first;
				yield* Effect.addFinalizer(() =>
					uninstallSystemPlugin(current.pluginId, current.activationId).pipe(Effect.ignore),
				);
				const removed = yield* uninstallSystemPlugin(first.pluginId, first.activationId);
				expect(removed).toEqual({ pluginId: first.pluginId });
				expect(yield* uninstallSystemPlugin(first.pluginId, first.activationId)).toEqual(removed);
				const replacement = yield* installTestSupportSystemPlugin(pluginPackage);
				current = replacement;
				expect(replacement.pluginId).toBe(first.pluginId);
				expect(replacement.activationId).not.toBe(first.activationId);
				assertTaggedError(
					yield* Effect.flip(uninstallSystemPlugin(first.pluginId, first.activationId)),
					"PluginNotFoundError",
				);
				expect(
					(yield* listAdminSystemPlugins()).some(
						({ packageId }) => packageId === pluginPackage.manifest.metadata.packageId,
					),
				).toBe(true);
			}),
	);

	it.live("runs a third-party plugin lifecycle without restarting", () =>
		Effect.gen(function* () {
			const suffix = yield* randomUuid;
			const eventSlug = `observed-${suffix}`;
			const resultEventSlug = `automated-result-${suffix}`;
			const pluginSlug = `e2e-lifecycle-${suffix}`;
			const externalId = `plugin-entity-${yield* randomUuid}`;
			const schemaSlug = `e2e-lifecycle-entity-${suffix}`;
			const providerSlug = `e2e-lifecycle-provider-${suffix}`;
			const automationSlug = `automation.e2e-lifecycle-${suffix}`;
			const providerEntry = `backend/providers/${providerSlug}/provider.sandbox.ts`;
			const automationEntry = `backend/automations/${automationSlug}.sandbox.ts`;
			const automationScript = {
				capabilities: [],
				slug: automationSlug,
				entry: automationEntry,
				oauthConnectionFields: [],
				executableDependencies: [],
				kind: "automation" as const,
				requiredPluginConfigKeys: [],
				optionalPluginConfigKeys: [],
				automationType: "automation" as const,
				name: "E2E Lifecycle Event Automation",
				inputProjection: { event: { properties: ["note"], compareProperties: [] } },
			} satisfies PluginScript;
			const providerSource = (name: string, category: string) =>
				providerSandboxSource({
					slug: providerSlug,
					entitySchema: schemaSlug,
					operations: [
						{
							operation: "details",
							result: fakeProviderDetailsResult({ name, properties: { category } }),
						},
						{
							operation: "search",
							result: fakeProviderSearchResult([{ externalId, title: name }]),
						},
					],
				});
			const initialProviderSource = providerSource("Lifecycle Entity", "initial");
			const providerScript = {
				...providerSandboxScript(initialProviderSource),
				entry: providerEntry,
				oauthConnectionFields: [],
				executableDependencies: [],
				optionalPluginConfigKeys: [],
			} satisfies PluginScript;
			const automationSource = `
import { defineAutomation } from "@ryot-io/plugin-backend-sdk/automation";
import { existingEntity } from "@ryot-io/plugin-backend-sdk/core";
import { Effect } from "@ryot-io/plugin-kit/effect";
import type { JsonValue } from "@ryot-io/plugin-kit/schema";
import { EntityId } from "@ryot-io/plugin-kit/schema";

const isJsonObject = (value: JsonValue): value is Readonly<Record<string, JsonValue>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export default defineAutomation({
  name: "E2E Lifecycle Event Automation",
  slug: ${yield* Schema.encodeEffect(Schema.fromJsonString(Schema.String))(automationSlug)},
  trigger: {
    targets: [{ owner: { kind: "self" }, resource: "event", operation: "create", eventSchemaSlug: ${yield* Schema.encodeEffect(Schema.fromJsonString(Schema.String))(eventSlug)}, entitySchemaSlug: ${yield* Schema.encodeEffect(Schema.fromJsonString(Schema.String))(schemaSlug)} }],
    inputProjection: { event: { properties: ["note"], compareProperties: [] } },
  },
  run: ({ automation }) => Effect.sync(() => {
    const payload = automation.payload;
    if (
      automation.causation.source !== "api" ||
      payload.category !== "change" ||
      payload.resource !== "event" ||
      payload.operation !== "create"
    ) {
      return {};
    }
    const event = payload.after;
    const hookMetadata = automation.hookMetadata;
    if (hookMetadata === undefined || !isJsonObject(hookMetadata)) return {};
    const hookLabel = hookMetadata["label"];
    if (typeof hookLabel !== "string") return {};
    const note = event.properties.note;
    if (typeof note !== "string") return {};
    return {
      changes: {
        events: {
          changes: [{ kind: "create" as const, itemIdentity: "result",
            entity: existingEntity(EntityId.make(event.entityId)),
            eventSchemaSlug: ${yield* Schema.encodeEffect(Schema.fromJsonString(Schema.String))(resultEventSlug)},
            properties: {
              note,
              sourceEventId: event.id,
              runId: automation.runId,
              hookLabel,
              hookSlug: automation.hookSlug,
            },
          }],
        },
      },
    };
  }),
});
`;
			let entityId: null | string = null;
			const provider = yield* Effect.acquireRelease(
				installTestPluginBundle({
					pluginSlug,
					scope: "system",
					scripts: [providerScript, automationScript],
					files: { [automationEntry]: automationSource, [providerEntry]: initialProviderSource },
					providers: [
						{
							slug: providerSlug,
							information: { source: "e2e" },
							rootEntitySchemaSlug: schemaSlug,
							name: manifestText("E2E Lifecycle Provider"),
						},
					],
					hooks: [
						{
							stage: "after",
							slug: automationSlug,
							causationSources: ["api"],
							scriptSlug: automationSlug,
							name: "E2E lifecycle event hook",
							metadata: { label: "lifecycle-hook" },
							targets: [
								{
									resource: "event",
									operation: "create",
									owner: { kind: "self" },
									eventSchemaSlug: eventSlug,
									entitySchemaSlug: schemaSlug,
								},
							],
						},
					],
					entitySchemas: [
						{
							icon: "box",
							slug: schemaSlug,
							name: manifestText("Lifecycle Item"),
							propertiesSchema: {
								unknownKeys: "strict",
								fields: {
									category: {
										type: "string",
										label: manifestText("Category"),
										description: "Fixture category",
									},
								},
							},
							eventSchemas: [
								{
									slug: eventSlug,
									name: manifestText("Observed"),
									propertiesSchema: {
										unknownKeys: "strict",
										fields: {
											note: {
												type: "string",
												label: manifestText("Note"),
												description: "Observed note",
											},
										},
									},
								},
								{
									slug: resultEventSlug,
									name: manifestText("Automated Result"),
									propertiesSchema: {
										unknownKeys: "strict",
										fields: {
											note: {
												type: "string",
												description: "Source note",
												label: manifestText("Note"),
											},
											runId: {
												type: "string",
												label: manifestText("Run ID"),
												description: "Bound automation run ID",
											},
											hookSlug: {
												type: "string",
												label: manifestText("Hook slug"),
												description: "Invoked automation hook slug",
											},
											sourceEventId: {
												type: "string",
												description: "Triggering event ID",
												label: manifestText("Source event ID"),
											},
											hookLabel: {
												type: "string",
												label: manifestText("Hook label"),
												description: "Inline automation hook metadata",
											},
										},
									},
								},
							],
						},
					],
				}),
				(installed) =>
					Effect.gen(function* () {
						const cleanupEntityId = entityId;
						if (cleanupEntityId) {
							yield* getApiClient()
								.adminCall((c) =>
									c.testSupport.deleteGlobalEntities({
										payload: { ids: [EntityId.make(cleanupEntityId)] },
									}),
								)
								.pipe(
									Effect.catch((error) =>
										Effect.logWarning("[plugins-e2e] entity cleanup failed (non-fatal)", error),
									),
								);
						}
						yield* uninstallTestPlugin(installed);
					}),
			);
			const { client: installedClient } = yield* createAuthenticatedClient();
			const listed = yield* listAdminSystemPlugins();
			const activePlugin = listed.find(
				({ packageId }) => packageId === provider.manifest.metadata.packageId,
			);
			assertPresent(activePlugin, "Missing hot-installed lifecycle plugin");
			expect(activePlugin).toMatchObject({
				version: "1.0.0",
				name: manifestText("E2E Test Plugin"),
				packageId: provider.manifest.metadata.packageId,
			});
			expect(activePlugin.activeRevisionId).toBe(provider.activePluginRevisionId);
			const definitions = yield* listEntities(installedClient);
			const lifecycleSchema = definitions.find(({ slug }) => slug === schemaSlug);
			assertPresent(lifecycleSchema, "Missing lifecycle entity schema catalog entry");
			expect(lifecycleSchema.eventSchemas.items.map(({ slug }) => slug).sort()).toEqual(
				[EventSchemaSlug.make(eventSlug), EventSchemaSlug.make(resultEventSlug)].sort(),
			);

			const originalScriptId = provider.scriptIds[providerSlug];
			assertPresent(originalScriptId, "Missing hot-installed provider script");
			const originalScripts = yield* listAdminSandboxScripts(provider.activePluginRevisionId);
			const storedScript = originalScripts.find(({ id }) => id === originalScriptId);
			assertPresent(storedScript, "Missing stored provider script");
			assertPresent(storedScript.providerId, "Missing hot-installed provider ID");
			const providerId = storedScript.providerId;
			const reingested = yield* reinstallTestPluginScript(
				originalScriptId,
				providerSource("Reingested Lifecycle Entity", "reingested"),
				providerScript,
			);
			const reingestedScriptId = reingested.scriptIds[providerSlug];
			assertPresent(reingestedScriptId, "Missing reingested provider script ID");
			expect(reingested.activePluginRevisionId).not.toBe(provider.activePluginRevisionId);
			const reingestedScript = (yield* listAdminSandboxScripts(
				reingested.activePluginRevisionId,
			)).find(({ id }) => id === reingestedScriptId);
			assertPresent(reingestedScript, "Missing reingested provider script");
			expect(reingestedScriptId).not.toBe(originalScriptId);
			expect(reingestedScript).toMatchObject({
				providerId,
				pluginRevisionId: reingested.activePluginRevisionId,
				slug: providerOperationScriptSlug(providerSlug, "details"),
			});
			expect(reingestedScript.contentHash).not.toBe(storedScript.contentHash);

			const { client, userId } = yield* createAuthenticatedClient();
			const search = yield* searchProviderEntities(client, {
				page: 1,
				providerId,
				pageSize: 5,
				query: "hot",
			});
			expect(search.providerId).toBe(providerId);
			expect(search.items).toHaveLength(1);
			const searchItem = search.items[0];
			assertPresent(searchItem, "Missing provider search item");
			expect(searchItem.title).toBe("Reingested Lifecycle Entity");

			const imported = yield* enqueueProviderEntityImport(client, {
				providerId: search.providerId,
				externalId: searchItem.externalId,
			});
			const importResult = yield* pollProviderEntityImportResult(client, imported.jobId);
			assertCompleted(importResult, "hot-installed provider import");
			entityId = importResult.data.id;
			expect(importResult.data.name).toBe("Reingested Lifecycle Entity");
			expect(
				requireObjectRecord(importResult.data.properties, "Missing imported entity properties"),
			).toEqual({ category: "reingested" });

			const eventResult = yield* client.call((c) =>
				c.events.create({
					payload: [
						{
							entityId: importResult.data.id,
							properties: { note: "lifecycle-observed" },
							eventSchemaSlug: EventSchemaSlug.make(eventSlug),
						},
					],
				}),
			);
			expect(eventResult).toMatchObject({ count: 1, failure: null });
			const eventOutcome = eventResult.outcomes[0];
			assert(eventOutcome?.status === "written");
			expect(eventOutcome.index).toBe(0);
			const event = yield* waitForEventWithSchema(client, importResult.data.id, eventSlug);
			expect(event).toMatchObject({
				id: eventOutcome.eventId,
				eventSchemaSlug: eventSlug,
				properties: { note: "lifecycle-observed" },
			});
			const automatedEvent = yield* waitForEventWithSchema(
				client,
				importResult.data.id,
				resultEventSlug,
			);
			expect(automatedEvent).toMatchObject({
				eventSchemaSlug: resultEventSlug,
				properties: {
					hookSlug: automationSlug,
					note: "lifecycle-observed",
					hookLabel: "lifecycle-hook",
					sourceEventId: eventOutcome.eventId,
				},
			});
			const automatedProperties = requireObjectRecord(
				automatedEvent.properties,
				"Missing automation execution properties",
			);
			expect(automatedProperties["runId"]).toEqual(anyOf(String));
			const reingestedPlugin = (yield* listAdminSystemPlugins()).find(
				({ packageId }) => packageId === provider.manifest.metadata.packageId,
			);
			assertPresent(reingestedPlugin, "Missing reingested lifecycle plugin");
			expect(reingestedPlugin.activeRevisionId).toBe(reingested.activePluginRevisionId);
			expect(reingestedPlugin.contentHash).not.toBe(activePlugin.contentHash);

			const refusal = yield* Effect.flip(
				getApiClient().adminCall((c) =>
					c.testSupport.uninstallSystemPlugin({
						params: { pluginId: provider.pluginId, activationId: provider.activationId },
					}),
				),
			);
			assertTaggedError(refusal, "PluginConflictError");
			expect(refusal.reason.code).toBe("entity-referenced");

			const deleted = yield* getApiClient().adminCall((c) =>
				c.testSupport.deleteGlobalEntities({
					payload: { ids: [EntityId.make(importResult.data.id)] },
				}),
			);
			expect(deleted).toEqual({ deleted: 1 });
			entityId = null;
			const uninstalled = yield* pollUntil(
				`uninstall of '${provider.pluginSlug}' after workflow pin release`,
				getApiClient()
					.adminCall((c) =>
						c.testSupport.uninstallSystemPlugin({
							params: { pluginId: provider.pluginId, activationId: provider.activationId },
						}),
					)
					.pipe(
						Effect.catchTag("PluginConflictError", (error) =>
							error.reason.code === "workflow-referenced"
								? Effect.succeed(null)
								: Effect.fail(error),
						),
					),
			);
			provider.active = false;
			expect(uninstalled).toEqual({ pluginId: reingestedPlugin.id });
			const after = yield* listAdminSystemPlugins();
			expect(
				after.some(({ packageId }) => packageId === provider.manifest.metadata.packageId),
			).toBe(false);
			expect((yield* listEntities(client)).some(({ slug }) => slug === schemaSlug)).toBe(false);
			const historicalFailure = yield* Effect.flip(
				enqueueSandboxScript(userId, {
					context: {},
					lane: "interactive",
					scriptId: reingestedScriptId,
				}),
			);
			assertTaggedError(historicalFailure, "TestSupportNotFound");
			expect(historicalFailure.reason).toEqual({
				code: "resource-not-found",
				diagnostic: "error.scripts.not-found",
			});
		}),
	);

	it.live("allows user plugin installation and rejects non-admin system administration", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const pluginSlug = `private-${yield* randomUuid}`;
			const manifest = testPluginManifest({ pluginSlug, entitySchemas: [] });
			const listed = yield* listPlugins(client);
			expect(listed.every(({ scope }) => scope === "system")).toBe(true);
			const installed = yield* installPrivatePluginPackage({
				client,
				config: {},
				pluginPackage: { manifest, files: {} },
			});
			const afterInstall = yield* listPlugins(client);
			expect(
				afterInstall.find(({ packageId }) => packageId === manifest.metadata.packageId),
			).toMatchObject({ config: {}, scope: "user" });
			const uninstalled = yield* client.call((c) =>
				c.plugins.uninstall({
					params: { installationId: installed.id, activationId: installed.activationId },
				}),
			);
			expect(uninstalled).toEqual({ id: installed.id, pluginId: installed.pluginId });
			const failures = yield* Effect.all([
				Effect.flip(
					client.call((c) =>
						c.adminRyotql.execute({
							payload: {
								arguments: {},
								source: { kind: "inline", document: adminSystemPluginsRecipe.document },
							},
						}),
					),
				),
				Effect.flip(
					client.call((c) =>
						c.testSupport.installSystemPlugin({
							payload: {
								manifest,
								source: {},
								compiledScripts: [],
								catalogs: manifestCatalogs(manifest, manifestEnglish),
							},
						}),
					),
				),
				Effect.flip(
					client.call((c) =>
						c.testSupport.uninstallSystemPlugin({
							params: {
								activationId: installed.activationId,
								pluginId: PluginId.make(`unauthorized-${crypto.randomUUID()}`),
							},
						}),
					),
				),
			]);
			for (const failure of failures) {
				assertTaggedError(failure, "AuthUnauthorized");
			}
		}),
	);
});
