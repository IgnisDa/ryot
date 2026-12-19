import { expect } from "bun:test";

import { BunCrypto } from "@effect/platform-bun";
import type { DbError } from "@ryot-io/contract/errors";
import type { IngestionIssue, IngestionOutcome } from "@ryot-io/contract/modules/imports/ingestion";
import { PluginBeforeHook } from "@ryot-io/contract/modules/plugins/manifest";
import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import {
	AutomationExecutionId,
	EntitySchemaSlug,
	ImportRunId,
	SandboxScriptId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import type { GenericImportWriteItem } from "@ryot-io/plugin-backend-sdk/imports";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { layer } from "@voila.dev/effect-bun-test";
import { and, eq } from "drizzle-orm";
import { Effect, Layer, Schema } from "effect";
import { Workflow } from "effect/workflow";
import { WorkflowEngine, WorkflowInstance } from "effect/workflow/WorkflowEngine";

import {
	insertManagedAsset,
	managedAssetProperty,
} from "#lib/domain/managed-asset-writes.test-support";
import { rootLifecycleCommand } from "#modules/automations/lifecycle/command";
import { LifecyclePolicies } from "#modules/automations/lifecycle/policies";
import { kernelWriter } from "#modules/changes/changes";
import { CommitConflict } from "#modules/changes/conflict";
import { ChangeSets } from "#modules/changes/service";
import { CollectionsRepository } from "#modules/collections/repository";
import { CollectionsService } from "#modules/collections/service";
import { RelationshipSchemaReader } from "#modules/definitions/relationship-schemas";
import { DefinitionRepository } from "#modules/definitions/repository";
import { EntityImportWorkflowOperations } from "#modules/entities/providers/operations-workflow";
import {
	type RecordedStatement,
	StatementLog,
} from "#modules/entities/statement-recording.test-support";
import {
	eventGroupFixture,
	eventGroupWorkflowLayer,
} from "#modules/events/event-groups.test-support";
import { IdempotencyKeys } from "#modules/mutations/idempotency";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { ScriptExecutionWorkflow } from "#modules/scripts/executions/workflow";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { DatabaseSession } from "#platform/db/session";
import { JobQueue } from "#platform/jobs/queue";
import { TransientValues } from "#platform/transient-values";
import * as tables from "#schema/tables/combined";
import { importRun } from "#schema/tables/imports";
import { makeWorkflowEngine } from "#testing/effect";

import { IngestionCaptures } from "./capture-service";
import { runGenericImportChunk } from "./generic-import-workflow";
import { ingestionTestRun, ingestionTestSource } from "./ingestion.test-support";
import { IntegrationEventWrites } from "./integration-event-writes";
import { genericImportOperationIdentity } from "./outcomes";
import { ImportsRepository, type RunKeyEntity } from "./repository";
import { ImportSourceStateStore } from "./runtime/source-state-store";

const noteSchemas = [
	{
		slug: "note",
		name: { key: "test.note" },
		propertiesSchema: {
			fields: {
				image: managedAssetProperty,
				text: { type: "string", description: "Text", label: { key: "test.text" } },
			},
		},
	},
] as const;

/**
 * Applies a chunk of the items built for the fixture. Every application runs each activity again, as
 * a retry after a commit whose activity result was lost. `committed` reads the first item's results.
 */
const chunkFixture = Effect.fnUntraced(function* (
	eventSchemas: Parameters<typeof eventGroupFixture>[0],
	itemOf: (
		fixture: Effect.Success<ReturnType<typeof eventGroupFixture>>,
		occurredAt: string,
	) => GenericImportWriteItem | ReadonlyArray<GenericImportWriteItem>,
	identities: ReadonlyArray<string>,
) {
	const fixture = yield* eventGroupFixture(eventSchemas);
	const revision = fixture.command.writeContext.pluginRevision;
	assert(revision);
	const accountUserId = fixture.command.accountUserId;
	assert(accountUserId);
	const active = yield* (yield* PluginRuntimeResolver).findPluginAvailableToUser(
		fixture.userId,
		revision.id,
	);
	assert(active?.installationId);
	const runId = ImportRunId.make(yield* randomUuid);
	yield* (yield* DatabaseSession).run((db) =>
		db.insert(importRun).values({ id: runId, source: "fixture", userId: fixture.userId }),
	);
	const command = {
		...rootLifecycleCommand({
			accountUserId,
			source: "import",
			lane: "background",
			importRunId: runId,
			itemIdentity: "record",
			occurredAt: fixture.command.occurredAt,
			executionId: AutomationExecutionId.make(runId),
			initiator: { kind: "user", id: fixture.userId },
		}),
		writeContext: fixture.command.writeContext,
	};
	const items = [itemOf(fixture, command.occurredAt)].flat();
	const [item] = items;
	assert(item);
	const runKeys = new Map<string, RunKeyEntity>();
	const outcomes = new Map<string, IngestionOutcome>();
	const transfers = new Map<string, string>();
	const activities: Array<{ readonly name: string; readonly exit: unknown }> = [];
	const issues = new Map<string, IngestionIssue>();
	const scope = { runId, userId: fixture.userId };
	const importLayer = Layer.mergeAll(
		Layer.mock(ImportSourceStateStore)({
			load: () =>
				Effect.succeed({
					...ingestionTestSource,
					files: {},
					pluginId: revision.id,
					pluginRevision: revision,
					pluginInstallationId: active.installationId,
				}),
		}),
		Layer.mock(IngestionCaptures)({
			read: () => Effect.succeed(Buffer.from(JSON.stringify({ items, failures: [] }))),
		}),
		Layer.mock(ImportsRepository)({
			lockOutcomes: () => Effect.void,
			getBatch: () => Effect.succeed(null),
			startBatch: () => Effect.succeed(true),
			projectBatch: () => Effect.succeed(true),
			registerBatch: () => Effect.succeed(true),
			getBatchIssues: () => Effect.sync(() => [...issues.values()].map((data) => ({ data }))),
			recordedOutcomeIds: (_scope, ids) =>
				Effect.sync(() => new Set(ids.filter((id) => outcomes.has(id)))),
			recordIssue: (_scope, issue) =>
				Effect.sync(() => {
					issues.set(issue.id, issue);
					return true;
				}),
			recordOutcome: (_scope, outcome) =>
				Effect.sync(() => {
					outcomes.set(outcome.operationId, outcome);
					return true;
				}),
			recordRunKeys: (_scope, entities) =>
				Effect.sync(() => {
					for (const { runKey, ...entity } of entities) {
						runKeys.set(runKey, entity);
					}
				}),
			recordTransferredEvents: (_scope, events) =>
				Effect.sync(() => {
					for (const entry of events) {
						transfers.set(entry.operationId, entry.eventId);
					}
				}),
			runKeyEntities: (_scope, keys) =>
				Effect.sync(() =>
					keys.flatMap((runKey) => {
						const entity = runKeys.get(runKey);
						return entity === undefined ? [] : [{ ...entity, runKey }];
					}),
				),
			getCapture: () =>
				Effect.succeed({
					ordinal: 0,
					id: "capture",
					state: "sealed",
					checkpoint: null,
					phase: "application",
					payload: { byteSize: 0, locator: "owned", checksum: "fingerprint" },
				}),
			getOutcomes: (_scope, ids) =>
				Effect.sync(
					() =>
						new Map(
							ids.flatMap((id) => {
								const outcome = outcomes.get(id);
								return outcome === undefined ? [] : [[id, outcome] as const];
							}),
						),
				),
			getIngestionRunControl: () =>
				Effect.succeed(
					ingestionTestRun({
						...scope,
						id: runId,
						pluginInstallationId: active.installationId,
						pins: {
							scriptId: "script-1",
							executionId: "import-owner",
							pluginRevisionId: revision.revisionId,
							pluginConfigRevisionId: revision.configRevisionId,
						},
					}),
				),
		}),
		Layer.succeed(WorkflowInstance, WorkflowInstance.initial(ScriptExecutionWorkflow, runId)),
		Layer.succeed(
			WorkflowEngine,
			makeWorkflowEngine({
				activityExecute: (activity) =>
					Effect.map(Effect.exit(activity.execute), (exit) => {
						activities.push({ exit, name: activity.name });
						return new Workflow.Complete({ exit });
					}),
			}),
		),
	);
	const apply = runGenericImportChunk({
		...scope,
		command,
		ordinal: 0,
		batchId: "batch",
		captureId: "capture",
		inputFingerprint: "fingerprint",
		artifactOwnerExecutionId: "import-owner",
	}).pipe(
		Effect.provideContext(
			yield* Layer.build(IntegrationEventWrites.layer.pipe(Layer.provideMerge(importLayer))),
		),
	);
	const committed = Effect.flatMap(IdempotencyKeys.make, (keys) =>
		keys.importItems({
			runId,
			userId: fixture.userId,
			itemIdentities: identities.map((id) => genericImportOperationIdentity(runId, item, id)),
		}),
	);
	return { ...fixture, apply, issues, runKeys, outcomes, committed, transfers, activities };
});

const recordFixture = (memberCount: number) =>
	chunkFixture(
		undefined,
		(fixture, occurredAt): GenericImportWriteItem => ({
			itemIndex: 0,
			recordId: "record",
			sourceLabel: "fixture",
			sourceIdentifier: "record",
			subjectEntityAlias: "session",
			relationships: [
				{
					properties: {},
					operationId: "link",
					targetAlias: "other",
					sourceAlias: "subject",
					outcome: { unit: "links", recordKind: "links" },
					relationshipSchemaSlug: fixture.relationshipSchemaSlug,
				},
			],
			entities: [
				{
					properties: {},
					name: "Subject",
					alias: "subject",
					existingOnly: true,
					operationId: "subject",
					entityId: fixture.subjectId,
					entitySchemaSlug: "subject",
				},
				{
					name: "Other",
					alias: "other",
					properties: {},
					operationId: "other",
					entitySchemaSlug: "subject",
				},
				{
					properties: {},
					alias: "session",
					operationId: "session",
					name: "Imported session",
					entitySchemaSlug: "session",
					outcome: { unit: "sessions", recordKind: "sessions" },
				},
			],
			events: [
				{
					occurredAt,
					operationId: "anchor",
					entityAlias: "subject",
					eventSchemaSlug: "anchor",
					sessionEntityAlias: "session",
					properties: { position: 0, kind: "primary", evidence: "recorded" },
				},
				...Array.from({ length: memberCount }, (_, index) => ({
					occurredAt,
					entityAlias: "subject",
					eventSchemaSlug: "member",
					sessionEntityAlias: "session",
					operationId: `member-${index}`,
					outcome: { unit: "members", recordKind: "members" },
					properties: { position: 0, amount: index, kind: "primary" },
				})),
			],
		}),
		[
			"session",
			"anchor",
			"link",
			...Array.from({ length: memberCount }, (_, index) => `member-${index}`),
		],
	);

const noteFixture = (properties: GenericImportWriteItem["events"][number]["properties"]) =>
	chunkFixture(
		noteSchemas,
		(fixture, occurredAt): GenericImportWriteItem => ({
			itemIndex: 0,
			recordId: "note",
			sourceLabel: "fixture",
			sourceIdentifier: "note",
			subjectEntityAlias: "created",
			events: [
				{
					occurredAt,
					properties,
					operationId: "note",
					entityAlias: "found",
					eventSchemaSlug: "note",
					outcome: { unit: "notes", recordKind: "notes" },
				},
			],
			relationships: [
				{
					properties: {},
					operationId: "link",
					targetAlias: "found",
					sourceAlias: "created",
					outcome: { unit: "links", recordKind: "links" },
					relationshipSchemaSlug: fixture.relationshipSchemaSlug,
				},
			],
			entities: [
				{
					properties: {},
					alias: "created",
					name: "Imported",
					operationId: "created",
					entitySchemaSlug: "subject",
					outcome: { unit: "subjects", recordKind: "subjects" },
				},
				{
					properties: {},
					alias: "found",
					name: "Ignored",
					operationId: "found",
					entitySchemaSlug: "subject",
					outcome: { unit: "subjects", recordKind: "subjects" },
					match: { properties: {}, name: "subject", nameNormalization: "slug" },
				},
			],
		}),
		["created", "found", "link", "note"],
	);

const referenceField = (kind: "entity-id" | "relationship-id") =>
	({
		type: "string",
		description: kind,
		reference: { kind },
		label: { key: "test.text" },
	}) as const;

/** An event-only item naming its subject by `runKey`. */
const runKeyNote = (
	operationId: string,
	runKey: string,
	properties: GenericImportWriteItem["events"][number]["properties"],
) => ({
	itemIndex: 0,
	entities: [],
	relationships: [],
	recordId: operationId,
	sourceLabel: "fixture",
	sourceIdentifier: operationId,
	subjectEntityAlias: { runKey },
	events: [
		{
			properties,
			operationId,
			entityAlias: { runKey },
			eventSchemaSlug: "note",
			occurredAt: "2024-01-01T00:00:00.000Z",
			outcome: { unit: "notes", recordKind: "notes" },
		},
	],
});

/** An item creating an entity under the run key `created`. */
const runKeyCreated = (operationId: string) => ({
	events: [],
	itemIndex: 0,
	relationships: [],
	recordId: operationId,
	sourceLabel: "fixture",
	subjectEntityAlias: "created",
	sourceIdentifier: operationId,
	entities: [
		{
			operationId,
			properties: {},
			alias: "created",
			name: "Imported",
			runKey: "created",
			entitySchemaSlug: "subject",
			outcome: { unit: "subjects", recordKind: "subjects" },
		},
	],
});

/**
 * A standalone item creating one entity and adding it to " Shelf ", which does not exist, and to the
 * user's existing collections "Existing" and "Strict", the last of which requires a member field.
 */
const membershipFixture = Effect.gen(function* () {
	const session = yield* DatabaseSession;
	yield* session.transaction(
		Effect.flatMap(DefinitionRepository, (definitions) =>
			definitions.replaceKernelDefinitions(kernelDefinitionSource()),
		),
	);
	const fixture = yield* chunkFixture(
		undefined,
		(): GenericImportWriteItem => ({
			events: [],
			itemIndex: 0,
			relationships: [],
			recordId: "member",
			sourceLabel: "fixture",
			sourceIdentifier: "member",
			subjectEntityAlias: "created",
			entities: [
				{
					properties: {},
					alias: "created",
					name: "Imported",
					operationId: "created",
					entitySchemaSlug: "subject",
					outcome: { unit: "subjects", recordKind: "subjects" },
				},
			],
			collectionMemberships: ["Shelf", "Existing", "Strict"].map((name) => ({
				entityAlias: "created",
				operationId: name.toLowerCase(),
				collectionName: name === "Shelf" ? " Shelf " : name,
				outcome: { unit: "memberships", recordKind: "memberships" },
			})),
		}),
		["created", "shelf", "existing", "strict"],
	);
	yield* session.run((db) =>
		db.insert(tables.entity).values(
			[
				{ fields: [], name: "Existing" },
				{ name: "Strict", fields: [{ key: "note", type: "text", label: "Note", required: true }] },
			].map(({ name, fields }) => ({
				name,
				userId: fixture.userId,
				entitySchemaSlug: "collection",
				properties: { membershipFields: fields },
			})),
		),
	);
	const collections = Effect.flatMap(DatabaseSession, (database) =>
		database.run((db) =>
			db
				.select({ id: tables.entity.id, name: tables.entity.name })
				.from(tables.entity)
				.where(
					and(
						eq(tables.entity.userId, fixture.userId),
						eq(tables.entity.entitySchemaSlug, "collection"),
					),
				),
		),
	);
	return { ...fixture, collections };
});

layer(
	Layer.provideMerge(
		Layer.mergeAll(
			Layer.provideMerge(
				CollectionsService.layer.pipe(
					Layer.provide(Layer.merge(CollectionsRepository.layer, RelationshipSchemaReader.layer)),
				),
				Layer.provideMerge(SandboxRepository.layer, eventGroupWorkflowLayer),
			),
			Layer.mock(JobQueue)({}),
			Layer.mock(TransientValues)({}),
			Layer.mock(EntityImportWorkflowOperations)({}),
		),
		BunCrypto.layerSecureRandom,
	),
)((test) => {
	test.effect(
		"resolves run keys across items, commits consecutive event-only items as one change set, and reports unknown and repeated keys",
		() =>
			Effect.gen(function* () {
				const fixture = yield* chunkFixture(
					noteSchemas,
					() => [
						runKeyCreated("created"),
						runKeyNote("one", "created", { text: "One" }),
						runKeyNote("two", "created", { text: "Two" }),
						runKeyNote("missing", "missing", { text: "Missing" }),
						runKeyCreated("again"),
						runKeyNote("earlier", "earlier", { text: "Earlier" }),
					],
					["created"],
				);
				fixture.runKeys.set("earlier", {
					itemIdentity: "earlier",
					entitySchemaSlug: "subject",
					entityId: fixture.subjectId,
				});
				yield* fixture.apply;
				yield* fixture.apply;
				expect(
					[...fixture.outcomes.values()].map(({ result, reason, operationId }) => ({
						reason,
						result,
						operationId,
					})),
				).toEqual(
					["missing", "again"].map((operationId) => ({
						operationId,
						result: "unsuccessful",
						reason: { key: null, code: "input-transformation-failed" },
					})),
				);
				expect([...fixture.issues.keys()]).toEqual(["missing", "again"]);
				expect(
					fixture.activities
						.map(({ name }) => name)
						.filter((name) => name.startsWith("commit-") || name.startsWith("record-")),
				).toEqual(
					Array.from({ length: 2 }, () => [
						"commit-generic-import-item-0",
						"commit-generic-import-events-1",
						"record-unsuccessful-intents-1",
						"record-unsuccessful-intents-4",
						"commit-generic-import-events-5",
					]).flat(),
				);
				const committed = fixture.runKeys.get("created");
				assert(committed !== undefined && "entityId" in committed);
				const { entityId } = committed;
				const database = yield* DatabaseSession;
				expect([...fixture.transfers.keys()]).toEqual(["one", "two", "earlier"]);
				const texts = Effect.fnUntraced(function* (entity: string) {
					const rows = yield* database.run((db) =>
						db
							.select({ id: tables.event.id, properties: tables.event.properties })
							.from(tables.event)
							.where(eq(tables.event.entityId, entity)),
					);
					return rows
						.map((row) => {
							const text = String(row.properties["text"]);
							expect(fixture.transfers.get(text.toLowerCase())).toBe(row.id);
							return text;
						})
						.sort(compareCodeUnits);
				});
				expect(yield* texts(entityId)).toEqual(["One", "Two"]);
				expect(yield* texts(fixture.subjectId)).toEqual(["Earlier"]);
			}),
		testTimeout,
	);

	test.effect(
		"resolves run keys in property reference fields only, records relationship run keys, and refuses a plugin item naming another owner",
		() =>
			Effect.gen(function* () {
				const fixture = yield* chunkFixture(
					[
						{
							slug: "note",
							name: { key: "test.note" },
							propertiesSchema: {
								fields: {
									about: referenceField("entity-id"),
									link: referenceField("relationship-id"),
									detail: {
										type: "object",
										description: "detail",
										label: { key: "test.text" },
										properties: {
											runKey: { type: "string", description: "text", label: { key: "test.text" } },
										},
									},
								},
							},
						},
					],
					(base) => [
						runKeyCreated("created"),
						{
							events: [],
							itemIndex: 0,
							entities: [],
							recordId: "link",
							sourceLabel: "fixture",
							sourceIdentifier: "link",
							subjectEntityAlias: { runKey: "created" },
							relationships: [
								{
									properties: {},
									runKey: "link",
									operationId: "link",
									sourceAlias: { runKey: "created" },
									targetAlias: { runKey: "created" },
									outcome: { unit: "links", recordKind: "links" },
									relationshipSchemaSlug: base.relationshipSchemaSlug,
								},
							],
						},
						runKeyNote("note", "created", {
							link: { runKey: "link" },
							about: { runKey: "created" },
						}),
						runKeyNote("missing", "created", { about: { runKey: "missing" } }),
						runKeyNote("plain", "created", { detail: { runKey: "absent" } }),
						{ ...runKeyCreated("foreign"), owner: { kind: "kernel" } },
					],
					["created"],
				);
				yield* fixture.apply;
				expect(
					[...fixture.outcomes.values()].map(({ reason, operationId }) => ({
						reason,
						operationId,
					})),
				).toEqual(
					["missing", "foreign"].map((operationId) => ({
						operationId,
						reason: { key: null, code: "input-transformation-failed" },
					})),
				);
				const created = fixture.runKeys.get("created");
				const link = fixture.runKeys.get("link");
				assert(created !== undefined && "entityId" in created);
				assert(link !== undefined && "relationshipId" in link);
				const notes = yield* (yield* DatabaseSession).run((db) =>
					db
						.select({ properties: tables.event.properties })
						.from(tables.event)
						.where(eq(tables.event.entityId, created.entityId)),
				);
				expect(notes.map(({ properties }) => stableStringify(properties)).sort()).toEqual(
					[{ about: created.entityId, link: link.relationshipId }, { detail: { runKey: "absent" } }]
						.map(stableStringify)
						.sort(),
				);
			}),
		testTimeout,
	);

	test.effect(
		"fails an event-group item whole when one of its events names an uncommitted run key",
		() =>
			Effect.gen(function* () {
				const fixture = yield* chunkFixture(
					undefined,
					(group, occurredAt): GenericImportWriteItem => ({
						itemIndex: 0,
						relationships: [],
						recordId: "record",
						sourceLabel: "fixture",
						sourceIdentifier: "record",
						subjectEntityAlias: "session",
						entities: [
							{
								properties: {},
								name: "Subject",
								alias: "subject",
								existingOnly: true,
								operationId: "subject",
								entityId: group.subjectId,
								entitySchemaSlug: "subject",
							},
							{
								properties: {},
								alias: "session",
								operationId: "session",
								name: "Imported session",
								entitySchemaSlug: "session",
								outcome: { unit: "sessions", recordKind: "sessions" },
							},
						],
						events: [
							{
								occurredAt,
								operationId: "anchor",
								entityAlias: "subject",
								eventSchemaSlug: "anchor",
								sessionEntityAlias: "session",
								properties: { position: 0, kind: "primary", evidence: "recorded" },
							},
							{
								occurredAt,
								operationId: "member",
								entityAlias: "subject",
								eventSchemaSlug: "member",
								sessionEntityAlias: { runKey: "missing" },
								outcome: { unit: "members", recordKind: "members" },
								properties: { amount: 1, position: 0, kind: "primary" },
							},
						],
					}),
					["session", "anchor", "member"],
				);
				yield* fixture.apply;
				expect(
					[...fixture.outcomes.values()].map(({ reason, operationId }) => [operationId, reason]),
				).toEqual(
					["session", "member"].map((operationId) => [
						operationId,
						{ key: null, code: "input-transformation-failed" },
					]),
				);
				expect(yield* fixture.committed).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"fails a run-keyed event-only item of an event group as its own commit would",
		() =>
			Effect.gen(function* () {
				const fixture = yield* chunkFixture(
					undefined,
					(_fixture, occurredAt) => ({
						itemIndex: 0,
						entities: [],
						relationships: [],
						recordId: "anchor",
						sourceLabel: "fixture",
						sourceIdentifier: "anchor",
						subjectEntityAlias: { runKey: "subject" },
						events: [
							{
								occurredAt,
								operationId: "anchor",
								eventSchemaSlug: "anchor",
								entityAlias: { runKey: "subject" },
								outcome: { unit: "anchors", recordKind: "anchors" },
								properties: { position: 0, kind: "primary", evidence: "recorded" },
							},
						],
					}),
					["anchor"],
				);
				fixture.runKeys.set("subject", {
					itemIdentity: "subject",
					entitySchemaSlug: "subject",
					entityId: fixture.subjectId,
				});
				yield* fixture.apply;
				expect(
					[...fixture.outcomes.values()].map(({ reason, result }) => [reason, result]),
				).toEqual([[{ key: null, code: "database-commit-failed" }, "unsuccessful"]]);
				expect(yield* fixture.committed).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"atomically imports the subject, relationships, and complete group and replays original items",
		() =>
			Effect.gen(function* () {
				const fixture = yield* recordFixture(101);
				yield* fixture.apply;
				yield* fixture.apply;
				expect([...fixture.outcomes.values()]).toEqual([]);
				expect(yield* fixture.committed).toHaveLength(104);
				const database = yield* DatabaseSession;
				expect(
					yield* database.run((db) =>
						db.select().from(tables.event).where(eq(tables.event.entityId, fixture.subjectId)),
					),
				).toHaveLength(102);
				expect(
					yield* database.run((db) =>
						db
							.select()
							.from(tables.relationship)
							.where(eq(tables.relationship.sourceEntityId, fixture.subjectId)),
					),
				).toHaveLength(1);
			}),
		testTimeout,
	);

	test.effect(
		"rolls back a grouped import's subject, relationships, events, and record items together",
		() =>
			Effect.gen(function* () {
				const fixture = yield* recordFixture(0);
				yield* fixture.apply;
				expect([...fixture.outcomes.values()].map((outcome) => outcome.result)).toEqual([
					"unsuccessful",
					"unsuccessful",
				]);
				expect(yield* fixture.committed).toEqual([]);
				const database = yield* DatabaseSession;
				expect(
					yield* database.run((db) =>
						db.select().from(tables.event).where(eq(tables.event.entityId, fixture.subjectId)),
					),
				).toHaveLength(0);
				expect(
					yield* database.run((db) =>
						db
							.select()
							.from(tables.relationship)
							.where(eq(tables.relationship.sourceEntityId, fixture.subjectId)),
					),
				).toHaveLength(0);
				expect(
					(yield* database.run((db) =>
						db
							.select()
							.from(tables.entity)
							.where(eq(tables.entity.entitySchemaPluginId, fixture.installed.pluginId)),
					)).filter((row) => row.entitySchemaSlug === "session"),
				).toHaveLength(0);
			}),
		testTimeout,
	);

	test.effect(
		"records a refused record's operations with its policy's reason",
		() =>
			Effect.gen(function* () {
				const fixture = yield* recordFixture(1);
				const plugin = fixture.command.writeContext.pluginRevision;
				assert(plugin);
				const hook = yield* Schema.decodeEffect(PluginBeforeHook)({
					slug: "guard",
					name: "Guard",
					stage: "before",
					scriptSlug: "guard",
					targets: [
						{
							resource: "entity",
							operation: "create",
							owner: { kind: "self" },
							entitySchemaSlug: "session",
						},
					],
				});
				const changeSets = yield* ChangeSets.make.pipe(
					Effect.provideService(
						LifecyclePolicies,
						LifecyclePolicies.of({
							run: ({ request: { items } }) =>
								Effect.succeed({
									items: items.map(({ itemIdentity }) => ({
										itemIdentity,
										decision: { action: "reject", reason: { key: "test.declined" } },
									})),
								}),
							match: () =>
								Effect.succeed([
									{
										hook,
										position: 0,
										pluginId: plugin.id,
										executionUserId: fixture.userId,
										plugin: {
											revisionId: plugin.revisionId,
											configRevisionId: plugin.configRevisionId,
										},
										script: {
											slug: "guard",
											contentHash: "hash",
											id: SandboxScriptId.make("guard"),
										},
									},
								]),
						}),
					),
				);
				yield* fixture.apply.pipe(Effect.provideService(ChangeSets, changeSets));
				expect(
					[...fixture.outcomes.values()].map(({ reason, result }) => [reason, result]),
				).toEqual(
					Array.from({ length: 3 }, () => [
						{ code: "policy-rejected", message: { key: "test.declined", namespace: plugin.id } },
						"unsuccessful",
					]),
				);
				expect(yield* fixture.committed).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"matches an entity in the item's commit and replays the commit when its activity runs again",
		() =>
			Effect.gen(function* () {
				const fixture = yield* noteFixture({ text: "Noted" });
				yield* fixture.apply;
				expect([...fixture.outcomes.values()]).toEqual([]);
				expect((yield* fixture.committed).map(({ result }) => result).sort()).toEqual([
					"created",
					"created",
					"created",
					"unchanged",
				]);
				const database = yield* DatabaseSession;
				const written = Effect.all([
					database.run((db) =>
						db
							.select()
							.from(tables.entity)
							.where(eq(tables.entity.entitySchemaPluginId, fixture.installed.pluginId)),
					),
					database.run((db) =>
						db.select().from(tables.event).where(eq(tables.event.entityId, fixture.subjectId)),
					),
				]);
				const [entities, events] = yield* written;
				expect(entities.map(({ name }) => name).sort()).toEqual(["Imported", "Subject"]);
				expect(events).toHaveLength(1);
				const links = yield* database.run((db) =>
					db
						.delete(tables.relationship)
						.where(eq(tables.relationship.targetEntityId, fixture.subjectId))
						.returning({ source: tables.relationship.sourceEntityId }),
				);
				const imported = entities.find(({ name }) => name === "Imported");
				assert(imported);
				expect(links).toEqual([{ source: imported.id }]);
				yield* fixture.apply;
				expect(yield* written).toEqual([entities, events]);
				expect(
					yield* database.run((db) =>
						db
							.select()
							.from(tables.relationship)
							.where(eq(tables.relationship.targetEntityId, fixture.subjectId)),
					),
				).toEqual([]);
				const [first, replayed] = fixture.activities
					.filter(({ name }) => name === "commit-generic-import-item-0")
					.map(({ exit }) => exit);
				expect(replayed).toEqual(first);
			}),
		testTimeout,
	);

	test.effect(
		"fails only the event of a standalone item naming another user's managed asset",
		() =>
			Effect.gen(function* () {
				const foreign = yield* insertManagedAsset(UserId.make("generic-import-asset-owner"));
				const fixture = yield* noteFixture({ image: foreign });
				yield* fixture.apply;
				expect((yield* fixture.committed).map(({ result }) => result)).toEqual([
					"created",
					"unchanged",
					"created",
				]);
				expect(
					[...fixture.outcomes.values()].map(({ result, reason, operationId }) => [
						operationId,
						result,
						reason,
					]),
				).toEqual([["note", "unsuccessful", { key: null, code: "database-commit-failed" }]]);
				const database = yield* DatabaseSession;
				expect(
					yield* database.run((db) =>
						db.select().from(tables.event).where(eq(tables.event.entityId, fixture.subjectId)),
					),
				).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"fails only the event of a standalone item whose subject entity the user cannot see",
		() =>
			Effect.gen(function* () {
				const unseen = yield* randomUuid;
				const fixture = yield* chunkFixture(
					noteSchemas,
					(_fixture, occurredAt): GenericImportWriteItem => ({
						itemIndex: 0,
						recordId: "note",
						relationships: [],
						sourceLabel: "fixture",
						sourceIdentifier: "note",
						subjectEntityAlias: "created",
						entities: [
							{
								properties: {},
								alias: "created",
								name: "Imported",
								operationId: "created",
								entitySchemaSlug: "subject",
								outcome: { unit: "subjects", recordKind: "subjects" },
							},
						],
						events: [
							{
								occurredAt,
								operationId: "note",
								entityAlias: "created",
								eventSchemaSlug: "note",
								subjectEntityId: unseen,
								properties: { text: "Noted" },
								outcome: { unit: "notes", recordKind: "notes" },
							},
						],
					}),
					["created", "note"],
				);
				yield* fixture.apply;
				expect(
					[...fixture.outcomes.values()].map(({ result, reason, operationId }) => [
						operationId,
						result,
						reason,
					]),
				).toEqual([["note", "unsuccessful", { key: null, code: "database-commit-failed" }]]);
				expect((yield* fixture.committed).map(({ result }) => result)).toEqual(["created"]);
			}),
		testTimeout,
	);

	test.effect(
		"fails an item naming an entity schema its plugin does not declare and writes none of it",
		() =>
			Effect.gen(function* () {
				const fixture = yield* chunkFixture(
					undefined,
					(): GenericImportWriteItem => ({
						events: [],
						itemIndex: 0,
						relationships: [],
						recordId: "undeclared",
						sourceLabel: "fixture",
						subjectEntityAlias: "created",
						sourceIdentifier: "undeclared",
						entities: [
							{
								properties: {},
								alias: "created",
								name: "Imported",
								operationId: "created",
								entitySchemaSlug: "subject",
								outcome: { unit: "subjects", recordKind: "subjects" },
							},
							{
								properties: {},
								name: "Collection",
								alias: "collection",
								operationId: "collection",
								entitySchemaSlug: "collection",
								outcome: { unit: "subjects", recordKind: "subjects" },
							},
						],
					}),
					["created", "collection"],
				);
				yield* fixture.apply;
				expect(
					[...fixture.outcomes.values()].map(({ result, reason, operationId }) => [
						operationId,
						result,
						reason,
					]),
				).toEqual(
					["created", "collection"].map((operationId) => [
						operationId,
						"unsuccessful",
						{ key: null, code: "database-commit-failed" },
					]),
				);
				expect(yield* fixture.committed).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"commits an item's collection memberships with the item, taking each authority lock once, and leaves out one its collection rejects",
		() =>
			Effect.gen(function* () {
				const fixture = yield* membershipFixture;
				const log = yield* StatementLog;
				const earlier = (yield* log.transactions).length;
				yield* fixture.apply;
				const commits = (yield* log.transactions)
					.slice(earlier)
					.filter((statements) =>
						statements.some(({ statement }) => statement.startsWith('insert into "relationship"')),
					);
				expect(commits).toHaveLength(1);
				const [commit] = commits;
				assert(commit);
				const count = (matches: (recorded: RecordedStatement) => boolean) =>
					commit.filter(matches).length;
				expect(
					["ryot-plugin-ingestion", `ryot-plugin-ingestion:user:${fixture.userId}`].map((key) =>
						count(
							({ params, statement }) =>
								statement.includes("pg_advisory_xact_lock_shared") && params.includes(key),
						),
					),
				).toEqual([1, 1]);
				expect(
					count(
						({ params, statement }) =>
							statement.includes("pg_advisory_xact_lock_shared") &&
							params.includes(`plugin-config:${fixture.installed.pluginId}`),
					),
				).toBe(1);
				expect(
					[
						'from "plugin_revision" inner join "plugin"',
						'for share of "plugin_installation"',
						'from "user" where "user"."id" = $1 limit $2 for share',
						'from "sandbox_script" left join "kernel_script"',
						'from "plugin" inner join "plugin_revision"',
					].map((fragment) => count(({ statement }) => statement.includes(fragment))),
				).toEqual([0, 1, 1, 1, 0]);
				yield* fixture.apply;
				expect(
					[...fixture.outcomes.values()].map(({ result, reason, operationId }) => [
						operationId,
						result,
						reason,
					]),
				).toEqual([["strict", "unsuccessful", { key: null, code: "membership-event-failed" }]]);
				expect((yield* fixture.committed).map(({ result }) => result)).toEqual([
					"created",
					"created",
					"created",
				]);
				const collections = yield* fixture.collections;
				expect(collections.map(({ name }) => name).sort()).toEqual(["Existing", "Shelf", "Strict"]);
				const database = yield* DatabaseSession;
				const [imported] = yield* database.run((db) =>
					db
						.select({ id: tables.entity.id })
						.from(tables.entity)
						.where(
							and(
								eq(tables.entity.name, "Imported"),
								eq(tables.entity.entitySchemaPluginId, fixture.installed.pluginId),
							),
						),
				);
				assert(imported);
				const memberOf = yield* database.run((db) =>
					db
						.select({ target: tables.relationship.targetEntityId })
						.from(tables.relationship)
						.where(
							and(
								eq(tables.relationship.sourceEntityId, imported.id),
								eq(tables.relationship.relationshipSchemaSlug, "member-of"),
							),
						),
				);
				const joined = collections
					.filter(({ name }) => name !== "Strict")
					.map(({ id }) => id)
					.sort();
				expect(memberOf.map(({ target }) => target).sort()).toEqual(joined);
				const added = yield* database.run((db) =>
					db
						.select({ entityId: tables.event.entityId, properties: tables.event.properties })
						.from(tables.event)
						.where(eq(tables.event.eventSchemaSlug, "add-entity-to-collection")),
				);
				expect(added.map(({ entityId }) => entityId).sort()).toEqual(joined);
				expect(added[0]?.properties).toMatchObject({
					entityId: imported.id,
					entitySchemaSlug: "subject",
				});
			}),
		testTimeout,
	);

	test.effect(
		"rejects a commit whose installation was revoked or account disabled after preparation",
		() =>
			Effect.gen(function* () {
				const fixture = yield* eventGroupFixture(undefined);
				const session = yield* DatabaseSession;
				const changeSets = yield* ChangeSets;
				const owned = definitionOwner(fixture.installed.pluginId);
				const installation = and(
					eq(tables.pluginInstallation.pluginId, fixture.installed.pluginId),
					eq(tables.pluginInstallation.userId, fixture.userId),
				);
				const commitRevoking = (revoke: Effect.Effect<unknown, DbError>, name: string) => {
					let locks = 0;
					return Effect.exit(
						changeSets.commit(
							{
								entity: {
									name,
									properties: {},
									target: { kind: "create" },
									entitySchemaSlug: EntitySchemaSlug.make("subject"),
								},
							},
							{ ...fixture.command, itemIdentity: name },
							{
								writer: kernelWriter(fixture.userId, owned),
								receipt: { load: Effect.succeed(null), record: () => Effect.succeed("recorded") },
								precondition: {
									written: () => Effect.void,
									check: () => Effect.succeed(true),
									lock: () =>
										++locks === 2 ? Effect.asVoid(session.detached(revoke)) : Effect.void,
								},
							},
						),
					);
				};
				const written = (name: string) =>
					session.run((db) =>
						db
							.select({ id: tables.entity.id })
							.from(tables.entity)
							.where(eq(tables.entity.name, name)),
					);
				const conflict = new CommitConflict({ reason: { code: "mutation-conflict" } });
				assertExitFails(
					yield* commitRevoking(
						session.run((db) =>
							db
								.update(tables.pluginInstallation)
								.set({ uninstalledAt: new Date() })
								.where(installation),
						),
						"Uninstalled",
					),
					conflict,
				);
				expect(yield* written("Uninstalled")).toEqual([]);
				yield* session.run((db) =>
					db.update(tables.pluginInstallation).set({ uninstalledAt: null }).where(installation),
				);
				assertExitFails(
					yield* commitRevoking(
						session.run((db) =>
							db
								.update(tables.user)
								.set({ disabledAt: new Date() })
								.where(eq(tables.user.id, fixture.userId)),
						),
						"Disabled",
					),
					conflict,
				);
				expect(yield* written("Disabled")).toEqual([]);
			}),
		testTimeout,
	);
});
