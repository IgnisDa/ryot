import { EntityId, EntitySchemaSlug } from "@ryot-app/contract/schema/brands";
import { column, document, eq, field, literal, rows, table } from "@ryot-app/ryotql";
import { arrayContaining, objectContaining } from "@ryot-app/testing/matchers";
import { randomUuid } from "@ryot-app/testing/random";
import { Effect } from "effect";

import {
	createAuthenticatedClient,
	createEntity,
	createPluginSchema,
	createRatedItem,
	cronActivityWorkflowSandboxSource,
	deleteUserAndWait,
	enqueueSandboxScript,
	entityRowsSandboxSource,
	eventRowsSandboxSource,
	executeRyotQL,
	fakeProviderDetailsResult,
	getApiClient,
	installSandboxScriptScoped,
	installTestPluginBundle,
	pollSandboxResult,
	pollUntil,
	providerSandboxSource,
	ratedItemEntitySchema,
	requireRows,
	requireRyotQLText,
	requireRyotQLValue,
	systemRyotqlProbeSandboxSource,
	uninstallTestPlugin,
} from "~/fixtures/kernel";
import { manifestText } from "~/fixtures/kernel/manifest-text";
import { assertCompleted, requirePresent } from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";

describe("sandbox RyotQL reads", () => {
	it.live("reads multiple visible entities through executeRyotql", () =>
		Effect.gen(function* () {
			const { client, userId } = yield* createAuthenticatedClient();
			const { reference } = yield* createPluginSchema(client);
			const first = yield* createEntity(client, {
				properties: {},
				name: "First entity",
				entitySchema: reference,
			});
			const second = yield* createEntity(client, {
				properties: {},
				name: "Second entity",
				entitySchema: reference,
			});
			const slug = `ryotql-entities-${yield* randomUuid}`;
			const { scriptId } = yield* installSandboxScriptScoped({
				slug,
				client,
				name: "Query entities",
				capabilities: ["executeRyotql"],
				source: entityRowsSandboxSource({ slug, name: "Query entities" }),
			});
			const { jobId } = yield* enqueueSandboxScript(userId, {
				scriptId,
				lane: "interactive",
				context: { ids: [first.id, second.id] },
			});

			const result = yield* pollSandboxResult(userId, jobId);
			expect(result.status).toBe("completed");
			assertCompleted(result, "query entities sandbox job");
			expect(result.error).toBeNull();
			expect(result.value).toHaveLength(2);
			expect(result.value).toEqual(
				arrayContaining([
					objectContaining({ id: first.id, name: "First entity" }),
					objectContaining({ id: second.id, name: "Second entity" }),
				]),
			);

			const { jobId: emptyJobId } = yield* enqueueSandboxScript(userId, {
				scriptId,
				lane: "interactive",
				context: { ids: [] },
			});
			const emptyResult = yield* pollSandboxResult(userId, emptyJobId);
			assertCompleted(emptyResult, "empty query entities sandbox job");
			expect(emptyResult.error).toBeNull();
			expect(emptyResult.value).toEqual([]);
		}),
	);

	it.live("reads filtered events through executeRyotql", () =>
		Effect.gen(function* () {
			const { client, userId } = yield* createAuthenticatedClient();
			const slug = `ryotql-events-${yield* randomUuid}`;
			const { scriptId, pluginId } = yield* installSandboxScriptScoped({
				slug,
				client,
				name: "Query events",
				capabilities: ["executeRyotql"],
				entitySchemas: [ratedItemEntitySchema],
				source: eventRowsSandboxSource({ slug, name: "Query events" }),
			});
			const { entityId, eventSchemaSlug, entitySchemaSlug } = yield* createRatedItem(
				client,
				pluginId,
			);
			yield* client.call((c) =>
				c.events.create({ payload: [{ entityId, eventSchemaSlug, properties: { rating: 5 } }] }),
			);
			const { jobId } = yield* enqueueSandboxScript(userId, {
				scriptId,
				lane: "interactive",
				context: { entityId, eventSchemaSlug, entitySchemaSlug },
			});

			const result = yield* pollSandboxResult(userId, jobId);
			assertCompleted(result, "query events sandbox job");
			expect(result.error).toBeNull();
			expect(result.value).toMatchObject([
				{ entityId, eventSchemaSlug, properties: { rating: 5 } },
			]);
		}),
	);

	it.live("runs a pinned system script through executeRyotql", () =>
		Effect.gen(function* () {
			const suffix = yield* randomUuid;
			const pluginSlug = `e2e-ryotql-system-${suffix}`;
			const providerSlug = `e2e-ryotql-system-provider-${suffix}`;
			const providerScriptSlug = `${providerSlug}.details`;
			const entitySchemaSlug = `e2e-ryotql-system-entity-${suffix}`;
			const scriptSlug = `e2e-ryotql-system-script-${suffix}`;
			const workflowSlug = `workflow.e2e-ryotql-system-${suffix}`;
			const cronSlug = `e2e-ryotql-system-cron-${suffix}`;
			const entry = `backend/providers/${providerSlug}/ryotql-system.sandbox.ts`;
			const providerEntry = `backend/providers/${providerSlug}/details.sandbox.ts`;
			const workflowEntry = "backend/workflows/ryotql-system.sandbox.ts";
			const entity = table("entity", "entity");
			const query = document({
				entities: rows(entity, {
					limit: 100,
					where: eq(column(entity, "entitySchemaSlug"), literal(entitySchemaSlug)),
					fields: [
						field("id", column(entity, "id")),
						field("name", column(entity, "name")),
						field("properties", column(entity, "properties")),
					],
				}),
			});
			const api = getApiClient();
			let globalEntityIds: EntityId[] = [];
			const installed = yield* Effect.acquireRelease(
				installTestPluginBundle({
					pluginSlug,
					scope: "system",
					crons: [
						{
							slug: cronSlug,
							scriptSlug: workflowSlug,
							schedule: { cron: "0 0 * * *" },
							description: "Run the RyotQL system probe",
						},
					],
					providers: [
						{
							slug: providerSlug,
							information: { source: "e2e" },
							rootEntitySchemaSlug: entitySchemaSlug,
							name: manifestText("RyotQL system provider"),
						},
					],
					entitySchemas: [
						{
							icon: "box",
							eventSchemas: [],
							slug: entitySchemaSlug,
							name: manifestText("RyotQL system entity"),
							propertiesSchema: {
								unknownKeys: "strict",
								fields: {
									rowCount: {
										type: "number",
										label: manifestText("Row count"),
										description: "Number of rows visible to the system script",
									},
								},
							},
						},
					],
					files: {
						[workflowEntry]: cronActivityWorkflowSandboxSource({
							slug: workflowSlug,
							activitySlug: scriptSlug,
							name: "RyotQL system probe run",
						}),
						[entry]: systemRyotqlProbeSandboxSource({
							query,
							slug: scriptSlug,
							entitySchemaSlug,
							queryName: "entities",
							name: "RyotQL system probe",
						}),
						[providerEntry]: providerSandboxSource({
							operation: "details",
							slug: providerScriptSlug,
							name: "RyotQL system provider details",
							result: fakeProviderDetailsResult({ name: "RyotQL system provider" }),
						}),
					},
					scripts: [
						{
							providerSlug,
							kind: "provider",
							capabilities: [],
							entry: providerEntry,
							slug: providerScriptSlug,
							providerOperation: "details",
							requiredPluginConfigKeys: [],
							name: "RyotQL system provider details",
						},
						{
							entry,
							providerSlug,
							activity: true,
							kind: "script",
							slug: scriptSlug,
							name: "RyotQL system probe",
							requiredPluginConfigKeys: [],
							capabilities: ["executeRyotql"],
						},
						{
							kind: "workflow",
							capabilities: [],
							slug: workflowSlug,
							entry: workflowEntry,
							requiredPluginConfigKeys: [],
							name: "RyotQL system probe run",
						},
					],
				}),
				(plugin) =>
					Effect.gen(function* () {
						if (globalEntityIds.length > 0) {
							yield* api
								.adminCall((c) =>
									c.testSupport.deleteGlobalEntities({ payload: { ids: globalEntityIds } }),
								)
								.pipe(Effect.ignore);
						}
						yield* uninstallTestPlugin(plugin).pipe(Effect.ignore);
					}),
			);
			const entitySchemaReference = {
				slug: EntitySchemaSlug.make(entitySchemaSlug),
				owner: { kind: "plugin" as const, pluginId: installed.pluginId },
			};
			const { client, userId } = yield* createAuthenticatedClient();
			yield* Effect.addFinalizer(() => deleteUserAndWait(userId).pipe(Effect.ignore));
			const globalEntity = yield* api.adminCall((c) =>
				c.testSupport.createGlobalEntity({
					payload: {
						properties: {},
						name: "Owned global entity",
						entitySchema: entitySchemaReference,
						externalId: `owned-global-${suffix}`,
					},
				}),
			);
			globalEntityIds = [globalEntity.id];
			yield* createEntity(client, {
				properties: {},
				name: "User entity",
				entitySchema: entitySchemaReference,
			});

			const trigger = yield* api.adminCall((c) =>
				c.testSupport.triggerPluginCron({ payload: { cronSlug, pluginId: installed.pluginId } }),
			);
			expect(trigger.status).toBe("executed");

			const response = yield* pollUntil(
				"system RyotQL probe",
				executeRyotQL(client, { source: { kind: "inline", document: query } }).pipe(
					Effect.map((result) => {
						const entityRowsResult = result.data.entities;
						if (entityRowsResult?.type !== "rows") {
							return null;
						}
						return entityRowsResult.items.some(
							(row) => requireRyotQLText(row, "name") === "RyotQL system probe",
						)
							? result
							: null;
					}),
				),
			);
			const entityRowsResult = requireRows(response.data.entities, "entities");
			const marker = requirePresent(
				entityRowsResult.items.find(
					(row) => requireRyotQLText(row, "name") === "RyotQL system probe",
				),
				"Expected system RyotQL marker",
			);
			globalEntityIds.push(EntityId.make(requireRyotQLText(marker, "id")));
			const properties = requireRyotQLValue(marker, "properties");
			expect(properties).toEqual({ rowCount: 1 });
		}),
	);
});
