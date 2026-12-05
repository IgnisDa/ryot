import { expect } from "bun:test";

import { PgClient } from "@effect/sql-pg";
import type { ContractPayload } from "@ryot-app/contract/client";
import {
	EntityId,
	EntitySchemaSlug,
	PluginId,
	RelationshipId,
	RelationshipSchemaSlug,
	SandboxProviderId,
	SandboxScriptId,
	UserId,
} from "@ryot-app/contract/schema/brands";
import { fixtureManifest } from "@ryot-app/contract/testing";
import { PluginClientArtifactFromBase64 } from "@ryot-app/plugin-client-contract";
import { assert } from "@ryot-app/testing/assert";
import { partialFake } from "@ryot-app/testing/fakes";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Ref, Schema } from "effect";

import { AuthService } from "#modules/accounts/auth/service";
import { LifecyclePlanner } from "#modules/automations/lifecycle/planning";
import { fakeCommit } from "#modules/changes/change-sets.test-support";
import type { ChangesWriter } from "#modules/changes/changes";
import { type CommitResult, emptyCommitResult } from "#modules/changes/receipts";
import { ChangeSets } from "#modules/changes/service";
import { RelationshipSchemaReader } from "#modules/definitions/relationship-schemas";
import { TranslationsRepository } from "#modules/entities/localization/repository";
import { EntitiesRepository } from "#modules/entities/repository";
import type { DomainLifecycleCommand } from "#modules/entities/write-context";
import { PluginInstallationService } from "#modules/plugins/installations/service";
import { PluginIngestionService } from "#modules/plugins/packages/ingestion-service";
import { PluginRepository } from "#modules/plugins/packages/repository";
import type { PluginSource } from "#modules/plugins/packages/types";
import { fixtureClientArtifact, withCatalogs } from "#modules/plugins/source.test-support";
import { RelationshipsRepository } from "#modules/relationships/repository";
import { PluginCronService } from "#modules/scheduler/plugin-cron";
import { ScriptExecutionService } from "#modules/scripts/executions/service";
import { databaseLayer, type MockOverrides } from "#testing/effect";

import { AutomationInspectionRepository } from "./automation-inspection-repository";
import { TestSupportService } from "./service";

const entityId = EntityId.make("entity-id");
const entitySchemaSlug = EntitySchemaSlug.make("entity-schema-id");
const entitySchemaPluginId = PluginId.make("entity-schema-plugin-id");
const entitySchema = {
	slug: entitySchemaSlug,
	owner: { kind: "plugin" as const, pluginId: entitySchemaPluginId },
};
const scriptId = SandboxScriptId.make("script-id");

const mockAuth = Layer.mock(AuthService);
const mockPluginIngestion = Layer.mock(PluginIngestionService);
const mockPluginInstallations = Layer.mock(PluginInstallationService);
const mockPluginRepository = Layer.mock(PluginRepository);
const mockPluginCrons = Layer.mock(PluginCronService);
const mockSandbox = Layer.mock(ScriptExecutionService);
const mockTranslations = Layer.mock(TranslationsRepository);
const mockChangeSets = Layer.mock(ChangeSets);
const mockRelationships = Layer.mock(RelationshipsRepository);
const mockRelationshipSchemas = Layer.mock(RelationshipSchemaReader);
const mockEntitiesRepository = Layer.mock(EntitiesRepository);
const makeServiceLayer = (
	overrides: {
		sandbox?: MockOverrides<typeof mockSandbox>;
		changeSets?: MockOverrides<typeof mockChangeSets>;
		pluginCrons?: MockOverrides<typeof mockPluginCrons>;
		translations?: MockOverrides<typeof mockTranslations>;
		relationships?: MockOverrides<typeof mockRelationships>;
		pluginIngestion?: MockOverrides<typeof mockPluginIngestion>;
		pluginRepository?: MockOverrides<typeof mockPluginRepository>;
		entitiesRepository?: MockOverrides<typeof mockEntitiesRepository>;
		pluginInstallations?: MockOverrides<typeof mockPluginInstallations>;
		relationshipSchemas?: MockOverrides<typeof mockRelationshipSchemas>;
	} = {},
) => {
	return TestSupportService.layer.pipe(
		Layer.provide(AutomationInspectionRepository.layer),
		Layer.provideMerge(
			Layer.mergeAll(
				databaseLayer,
				Layer.succeed(PgClient.PgClient, partialFake<PgClient.PgClient>({})),
				Layer.mock(LifecyclePlanner)({ plan: () => Effect.die("unused") }),
				mockEntitiesRepository({ ...overrides.entitiesRepository }),
				mockAuth({ handler: () => Promise.reject(new Error("unused")) }),
				mockSandbox({ ...overrides.sandbox }),
				mockPluginCrons({
					trigger: (pluginId, cronSlug) =>
						Effect.succeed({ cronSlug, pluginId, status: "notFound" as const }),
					...overrides.pluginCrons,
				}),
				mockPluginIngestion({ ...overrides.pluginIngestion }),
				mockPluginInstallations({ ...overrides.pluginInstallations }),
				mockPluginRepository({ ...overrides.pluginRepository }),
				mockTranslations({ ...overrides.translations }),
				mockChangeSets({ ...overrides.changeSets }),
				mockRelationships({ ...overrides.relationships }),
				mockRelationshipSchemas({ ...overrides.relationshipSchemas }),
			),
		),
	);
};

const recordingServiceLayer = <A>(
	overrides: (
		record: (observation: A) => Effect.Effect<void>,
		recorded: Effect.Effect<ReadonlyArray<A>>,
	) => Parameters<typeof makeServiceLayer>[0],
) => {
	const Recorded = Context.Service<Effect.Effect<ReadonlyArray<A>>>(
		"test/RecordedTestSupportCalls",
	);
	return {
		recorded: Effect.flatten(Recorded),
		layer: Layer.unwrap(
			Effect.gen(function* () {
				const observations = yield* Ref.make<ReadonlyArray<A>>([]);
				const recorded = Ref.get(observations);
				return makeServiceLayer(
					overrides(
						(observation) => Ref.update(observations, (all) => [...all, observation]),
						recorded,
					),
				).pipe(Layer.provideMerge(Layer.succeed(Recorded, recorded)));
			}),
		),
	};
};

const persistedPluginResult = (revision: string) => ({
	id: "plugin-id",
	activationId: "activation-id",
	activeRevisionId: `revision-${revision}`,
	scripts: [{ slug: "fixture.script", id: `script-${revision}` }],
});

const systemPluginManifest = {
	...fixtureManifest(),
	client: {
		homeView: null,
		apiVersion: 1 as const,
		exports: {
			"fixture-page": {
				kind: "page" as const,
				entry: "client/page.tsx",
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
			},
		},
	},
};
const systemPluginClient = systemPluginManifest.client;
assert(systemPluginClient);

type SystemPluginObservation =
	| { kind: "install"; input: PluginSource }
	| { kind: "update"; input: PluginSource & { pluginId: string; contentHash: string } }
	| {
			kind: "result";
			identity: Parameters<PluginRepository["Service"]["findTestSupportOperationResult"]>[0];
	  };

const systemPluginIngestion = recordingServiceLayer<SystemPluginObservation>(
	(record, recorded) => ({
		pluginIngestion: {
			installPlugin: (input) =>
				record({ input, kind: "install" }).pipe(
					Effect.as({ pluginId: PluginId.make("plugin-id") }),
				),
			updatePlugin: (input) =>
				record({ input, kind: "update" }).pipe(
					Effect.as({ pluginId: PluginId.make(input.pluginId) }),
				),
		},
		pluginRepository: {
			findTestSupportOperationResult: (identity) =>
				record({ identity, kind: "result" }).pipe(
					Effect.andThen(recorded),
					Effect.map((observations) => ({
						...persistedPluginResult(
							observations.some((observation) => observation.kind === "update") ? "v2" : "v1",
						),
						installationId: null,
						configRevisionId: null,
					})),
				),
		},
	}),
);

layer(systemPluginIngestion.layer)((test) => {
	test.effect(
		"returns persisted system plugin identity after real ingestion completes",
		() => {
			const compiledClient = fixtureClientArtifact(
				systemPluginManifest.metadata.packageId,
				systemPluginClient,
			);
			const compiledScripts = [
				{ format: 1, javascript: "compiled", entry: "backend/automations/fixture.sandbox.ts" },
			];
			return Effect.gen(function* () {
				const result = yield* (yield* TestSupportService).installSystemPlugin(
					withCatalogs({
						compiledScripts,
						manifest: systemPluginManifest,
						compiledClient: yield* Schema.encodeUnknownEffect(PluginClientArtifactFromBase64)(
							compiledClient,
						),
					}),
				);
				expect(yield* systemPluginIngestion.recorded).toEqual([
					{
						kind: "install",
						input: withCatalogs({
							compiledClient,
							compiledScripts,
							manifest: systemPluginManifest,
						}),
					},
					{ kind: "result", identity: { pluginId: "plugin-id" } },
				]);
				expect(result).toEqual<unknown>({
					installationId: null,
					pluginId: "plugin-id",
					configRevisionId: null,
					activationId: "activation-id",
					activePluginRevisionId: "revision-v1",
					scripts: [{ id: "script-v1", slug: "fixture.script" }],
				});
			});
		},
		testTimeout,
	);
	test.effect(
		"updates an exact system plugin with its source hash",
		() => {
			const compiledClient = fixtureClientArtifact(
				systemPluginManifest.metadata.packageId,
				systemPluginClient,
			);
			const compiledScripts = [
				{
					format: 1,
					javascript: "compiled update",
					entry: "backend/automations/fixture.sandbox.ts",
				},
			];
			const pluginId = PluginId.make("plugin-id");
			const contentHash = "current-source-hash";
			return Effect.gen(function* () {
				const result = yield* (yield* TestSupportService).updateSystemPlugin(
					pluginId,
					withCatalogs({
						contentHash,
						compiledScripts,
						manifest: systemPluginManifest,
						compiledClient: yield* Schema.encodeUnknownEffect(PluginClientArtifactFromBase64)(
							compiledClient,
						),
					}),
				);
				expect((yield* systemPluginIngestion.recorded).slice(-2)).toEqual([
					{
						kind: "update",
						input: withCatalogs({
							pluginId,
							contentHash,
							compiledClient,
							compiledScripts,
							manifest: systemPluginManifest,
						}),
					},
					{ kind: "result", identity: { pluginId } },
				]);
				expect(result.activePluginRevisionId).toBe<unknown>("revision-v2");
			});
		},
		testTimeout,
	);
});

const translationUpserts = recordingServiceLayer<unknown>((record) => ({
	translations: {
		upsertOverlay: (input) =>
			record({ input }).pipe(Effect.as({ entityId: input.entityId, language: input.language })),
		findEntityById: (id) =>
			Effect.succeed({
				id,
				userId: null,
				properties: {},
				name: "Entity",
				occursAt: null,
				providerId: null,
				externalId: null,
				entitySchemaSlug,
				populatedAt: null,
				entitySchemaPluginId,
				contentGeneration: 7,
				createdAt: new Date(0),
				updatedAt: new Date(0),
				checkAfter: new Date(0),
				relatedPopulatedAt: null,
				collectionOrderRevision: 0,
				relatedPopulationStartedAt: null,
				relatedPopulationGeneration: null,
			}),
	},
}));

layer(translationUpserts.layer)((test) => {
	test.effect(
		"returns the translation identity from an upsert",
		() =>
			Effect.gen(function* () {
				const result = yield* (yield* TestSupportService).upsertEntityTranslation({
					entityId,
					language: "es",
					name: "Nombre",
					properties: null,
				});
				expect(result).toEqual({ entityId, language: "es" });
				expect((yield* translationUpserts.recorded).at(-1)).toMatchObject({
					input: { entityId, language: "es", name: "Nombre", sourceContentGeneration: 7 },
				});
			}),
		testTimeout,
	);
});

const populatedAt = "2026-07-20T12:00:00.000Z";
const populatedAtDate = new Date(populatedAt);
const unpopulatedEntity = {
	id: entityId,
	name: "Entity",
	entitySchemaSlug,
	externalId: null,
	providerId: null,
	populatedAt: null,
	entitySchemaPluginId,
	createdAt: populatedAt,
	updatedAt: populatedAt,
	properties: { title: "Entity" },
};

const committed = (
	result: Partial<Pick<CommitResult, "deleted" | "entities">> = {},
): CommitResult => ({ ...emptyCommitResult, ...result });

const entityUpdates = recordingServiceLayer<unknown>((record) => ({
	entitiesRepository: {
		getById: () => Effect.succeed(unpopulatedEntity),
		stampRelatedPopulated: (stampedEntityId, relatedPopulatedAt) =>
			record({ stampedEntityId, relatedPopulatedAt }),
	},
	changeSets: {
		commit: fakeCommit(({ command, options, changes: input }) =>
			record({ input, command, writer: options.writer }).pipe(
				Effect.as(
					committed({
						entities: [{ itemIdentity: "update", entity: { ...unpopulatedEntity, populatedAt } }],
					}),
				),
			),
		),
	},
}));

layer(entityUpdates.layer)((test) => {
	test.effect(
		"updates populatedAt without changing entity fields",
		() =>
			Effect.gen(function* () {
				const service = yield* TestSupportService;
				yield* service.setEntityPopulatedAt(entityId, populatedAt, "base");
				expect((yield* entityUpdates.recorded).at(-1)).toMatchObject({
					writer: { userId: null, kind: "kernel", owner: entitySchema.owner },
					command: {
						writeContext: null,
						itemIdentity: '["test-support:set-entity-populated-at","entity-id"]',
						causation: { source: "api", initiator: { id: null, kind: "system" } },
					},
					input: {
						entities: {
							updates: [
								{
									populatedAt,
									entitySchemaSlug,
									name: unpopulatedEntity.name,
									properties: unpopulatedEntity.properties,
									target: {
										entityId,
										kind: "update",
										expected: {
											name: unpopulatedEntity.name,
											updatedAt: unpopulatedEntity.updatedAt,
											properties: unpopulatedEntity.properties,
										},
									},
								},
							],
						},
					},
				});
				expect(yield* entityUpdates.recorded).toHaveLength(1);
			}),
		testTimeout,
	);

	test.effect(
		"stamps the related level with populatedAt for a full seed",
		() =>
			Effect.gen(function* () {
				const service = yield* TestSupportService;
				yield* service.setEntityPopulatedAt(entityId, populatedAt, "full");
				expect((yield* entityUpdates.recorded).at(-1)).toEqual({
					stampedEntityId: entityId,
					relatedPopulatedAt: populatedAtDate,
				});
			}),
		testTimeout,
	);
});

const providerId = SandboxProviderId.make("provider-id");
const providerEntity = {
	providerId,
	id: entityId,
	name: "Entity",
	entitySchemaSlug,
	populatedAt: null,
	entitySchemaPluginId,
	externalId: "external-id",
	properties: { title: "Entity" },
	createdAt: "2026-07-20T12:00:00.000Z",
	updatedAt: "2026-07-20T12:00:00.000Z",
};

const globalEntityCreates = recordingServiceLayer<unknown>((record) => ({
	changeSets: {
		commit: fakeCommit(({ command, options, changes: input }) =>
			record({ input, command, writer: options.writer }).pipe(
				Effect.as(committed({ entities: [{ itemIdentity: "create", entity: providerEntity }] })),
			),
		),
	},
}));

layer(globalEntityCreates.layer)((test) => {
	test.effect(
		"creates global entities with provider provenance",
		() =>
			Effect.gen(function* () {
				const service = yield* TestSupportService;
				expect(
					yield* service.createGlobalEntity({
						providerId,
						entitySchema,
						name: providerEntity.name,
						externalId: providerEntity.externalId,
						properties: providerEntity.properties,
					}),
				).toEqual(providerEntity);
				expect((yield* globalEntityCreates.recorded).at(-1)).toMatchObject({
					writer: { userId: null, kind: "kernel", owner: entitySchema.owner },
					command: {
						writeContext: null,
						itemIdentity: "test-support:create-global-entity",
						causation: { source: "api", initiator: { id: null, kind: "system" } },
					},
					input: {
						entities: {
							creates: [
								{
									entitySchemaSlug,
									populatedAt: null,
									name: providerEntity.name,
									externalId: providerEntity.externalId,
									properties: providerEntity.properties,
									provider: { providerId, updateExisting: false },
								},
							],
						},
					},
				});
			}),
		testTimeout,
	);
});

const rootFactEntity = {
	id: entityId,
	name: "Entity",
	properties: {},
	entitySchemaSlug,
	externalId: null,
	providerId: null,
	populatedAt: null,
	entitySchemaPluginId,
	createdAt: "2026-07-20T12:00:00.000Z",
	updatedAt: "2026-07-20T12:00:00.000Z",
};

const populatedCreates = recordingServiceLayer<unknown>((record) => ({
	entitiesRepository: { stampRelatedPopulated: () => Effect.void },
	changeSets: {
		commit: fakeCommit(({ command, options, changes: input }) =>
			record({ input, command, writer: options.writer }).pipe(
				Effect.as(
					committed({
						entities: [
							{
								itemIdentity: "create",
								entity: { ...rootFactEntity, populatedAt: "2026-07-21T00:00:00.000Z" },
							},
						],
					}),
				),
			),
		),
	},
}));

layer(populatedCreates.layer)((test) => {
	test.effect(
		"creates a populated global entity in one lifecycle command",
		() =>
			Effect.gen(function* () {
				yield* (yield* TestSupportService).createGlobalEntity({
					entitySchema,
					name: "Entity",
					properties: {},
					populatedAt: "2026-07-21T00:00:00.000Z",
				});
				expect(yield* populatedCreates.recorded).toMatchObject([
					{
						command: { itemIdentity: "test-support:create-global-entity" },
						input: { entities: { creates: [{ populatedAt: "2026-07-21T00:00:00.000Z" }] } },
					},
				]);
			}),
		testTimeout,
	);
});

const relationshipSchemaSlug = RelationshipSchemaSlug.make("related");
const relationshipSchemaPluginId = PluginId.make("relationship-schema-plugin-id");
const relationshipSchema = {
	slug: relationshipSchemaSlug,
	owner: { kind: "plugin" as const, pluginId: relationshipSchemaPluginId },
};
const relationship = {
	properties: {},
	wasInserted: true,
	relationshipSchemaSlug,
	scope: "global" as const,
	sourceEntityId: entityId,
	relationshipSchemaPluginId,
	createdAt: "2026-07-20T12:00:00.000Z",
	updatedAt: "2026-07-20T12:00:00.000Z",
	id: RelationshipId.make("relationship-id"),
	targetEntityId: EntityId.make("target-id"),
};

type StoredRelationship = NonNullable<
	Effect.Success<ReturnType<RelationshipsRepository["Service"]["findRelationship"]>>
>;

const mutationCommands = recordingServiceLayer<{
	input?: unknown;
	writer?: ChangesWriter;
	userId?: null | UserId;
	command?: DomainLifecycleCommand;
	kind: "delete" | "relationship" | "relationship-schema";
	reference?: ContractPayload<"testSupport", "upsertGlobalRelationship">["relationshipSchema"];
}>((record, recorded) => ({
	entitiesRepository: { getById: () => Effect.succeed(rootFactEntity) },
	relationships: {
		findRelationship: () =>
			Effect.map(recorded, (calls) => {
				const { wasInserted: _, ...stored } = relationship;
				return calls.some(({ kind }) => kind === "relationship")
					? partialFake<StoredRelationship>(stored)
					: null;
			}),
	},
	changeSets: {
		commit: fakeCommit(({ command, options, changes: input }) =>
			input.entities?.deletes
				? record({ input, command, kind: "delete", writer: options.writer }).pipe(
						Effect.as(committed({ deleted: input.entities.deletes.map((item) => item.entityId) })),
					)
				: record({ input, command, kind: "relationship", writer: options.writer }).pipe(
						Effect.as(committed()),
					),
		),
	},
	relationshipSchemas: {
		findByReference: (reference, userId) =>
			record({ userId, reference, kind: "relationship-schema" }).pipe(
				Effect.as({
					isBuiltin: false,
					id: relationshipSchemaSlug,
					slug: relationshipSchemaSlug,
					targetEntitySchemaSlug: null,
					sourceEntitySchemaSlug: null,
					propertiesSchema: { fields: {} },
					pluginId: relationshipSchemaPluginId,
					name: { namespace: "kernel", key: "test.related" },
				}),
			),
	},
}));

layer(mutationCommands.layer)((test) => {
	test.effect(
		"unwraps test relationship and delete mutation results",
		() =>
			Effect.gen(function* () {
				const service = yield* TestSupportService;
				expect(
					yield* service.upsertGlobalRelationship({
						relationshipSchema,
						sourceEntityId: entityId,
						targetEntityId: relationship.targetEntityId,
					}),
				).toEqual(relationship);
				expect(yield* service.deleteGlobalEntities([entityId])).toBe(1);
				const commands = yield* mutationCommands.recorded;
				expect(commands.find((entry) => entry.kind === "relationship-schema")).toEqual({
					userId: null,
					kind: "relationship-schema",
					reference: relationshipSchema,
				});
				expect(commands.find((entry) => entry.kind === "relationship")).toMatchObject({
					writer: { userId: null, kind: "kernel", owner: relationshipSchema.owner },
					input: {
						globalRelationships: [
							{ paging: { kind: "page" }, relationshipSchemaSlug: relationshipSchema.slug },
						],
					},
				});
				const commandFor = (kind: "delete" | "relationship") =>
					commands.findLast((entry) => entry.kind === kind)?.command;
				expect(commandFor("relationship")?.causation).toMatchObject({
					source: "api",
					initiator: { id: null, kind: "system" },
				});
				expect(commandFor("relationship")?.writeContext).toBeNull();
				expect(commandFor("relationship")?.itemIdentity).toBe(
					'["test-support:upsert-global-relationship",{"owner":{"kind":"plugin","pluginId":"relationship-schema-plugin-id"},"slug":"related"},"entity-id","target-id"]',
				);
				expect(commandFor("delete")?.causation).toMatchObject({
					source: "api",
					initiator: { id: null, kind: "system" },
				});
				expect(commandFor("delete")?.writeContext).toBeNull();
				expect(commands.find((entry) => entry.kind === "delete")).toMatchObject({
					input: { entities: { deletes: [{ entityId, entitySchemaSlug }] } },
					writer: { userId: null, kind: "kernel", owner: entitySchema.owner },
				});
			}),
		testTimeout,
	);
});

const sandboxEnqueues = recordingServiceLayer<unknown>((record) => ({
	sandbox: {
		enqueue: (userId, payload, lane) =>
			record({ lane, userId, payload }).pipe(
				Effect.as({ jobId: "job-id", executionId: "execution-id" }),
			),
	},
}));

layer(sandboxEnqueues.layer)((test) => {
	test.effect(
		"delegates sandbox execution with the explicit executing user",
		() => {
			const executingUserId = UserId.make("user-id");
			return Effect.gen(function* () {
				const service = yield* TestSupportService;
				expect(
					yield* service.enqueueSandbox({ scriptId, executingUserId, lane: "interactive" }),
				).toEqual({ jobId: "job-id", executionId: "execution-id" });
				expect((yield* sandboxEnqueues.recorded).at(-1)).toEqual({
					lane: "interactive",
					payload: { scriptId },
					userId: executingUserId,
				});
			});
		},
		testTimeout,
	);
});

const cronTriggers = recordingServiceLayer<ReadonlyArray<string>>((record) => ({
	pluginCrons: {
		trigger: (pluginId, cronSlug, executionId) =>
			record([pluginId, cronSlug, executionId]).pipe(
				Effect.as({
					cronSlug,
					pluginId,
					executionId,
					status: "executed" as const,
					result: { status: "completed" },
				}),
			),
	},
}));

layer(cronTriggers.layer)((test) => {
	test.effect(
		"triggers exactly one requested plugin cron with a manual execution id",
		() =>
			Effect.gen(function* () {
				const service = yield* TestSupportService;
				const pluginId = PluginId.make("example-plugin-id");
				const result = yield* service.triggerPluginCron({ pluginId, cronSlug: "monitor" });
				const triggerInput = (yield* cronTriggers.recorded).at(-1);
				expect(result.status).toBe("executed");
				expect(triggerInput?.slice(0, 2)).toEqual([pluginId, "monitor"]);
				expect(triggerInput?.[2]).toMatch(/^plugin-cron-manual-/);
			}),
		testTimeout,
	);
});
