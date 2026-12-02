import assert from "node:assert/strict";

import { BunFileSystem, BunRuntime } from "@effect/platform-bun";
import type { PluginManifest } from "@ryot-app/contract/modules/plugins/manifest";
import { UserId } from "@ryot-app/contract/schema/brands";
import { manifestCatalogs } from "@ryot-app/contract/testing";
import { reportProcessMemory } from "@ryot-app/testing/process-memory";
import { sql } from "drizzle-orm";
import { Effect, FileSystem, Layer, Schema, Stream } from "effect";

import { AuthRepository } from "#modules/accounts/auth/repository";
import { ManagedAssetsService } from "#modules/assets/storage/managed-assets";
import { AssistantProviderRepository } from "#modules/assistant/provider-repository";
import { AssistantRepository } from "#modules/assistant/repository";
import { AutomationsRepository } from "#modules/automations/repository";
import { BackupsRepository } from "#modules/backups/runs/repository";
import { BackupStaging } from "#modules/backups/staging";
import { CalendarSourcesRepository } from "#modules/calendar-sources/repository";
import { DefinitionRepository } from "#modules/definitions/repository";
import { FoldMarks } from "#modules/derived-values/marks";
import { TranslationsRepository } from "#modules/entities/localization/repository";
import { EntitiesRepository } from "#modules/entities/repository";
import { EventsRepository } from "#modules/events/repository";
import { IntegrationsRepository } from "#modules/integrations/repository";
import { PageAuthoringRepository } from "#modules/pages/authoring/repository";
import { PluginInstallationRepository } from "#modules/plugins/installations/repository";
import { pluginContentHash } from "#modules/plugins/packages/pipeline";
import { PluginRepository } from "#modules/plugins/packages/repository";
import {
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import { PublicationsRepository } from "#modules/publications/repository";
import { RelationshipsRepository } from "#modules/relationships/repository";
import { RemindersRepository } from "#modules/reminders/repository";
import { SavedViewsRepository } from "#modules/saved-views/repository";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";

import { createArchiveStream, validateArchiveStream } from "./archive/archive";
import { BackupExportSnapshot } from "./export/snapshot";
import { BackupRestoreWriter } from "./restore/writer";

const sourceUserId = UserId.make("owner");
const targetUserId = UserId.make("recipient");
const memoryRecordCount = Effect.runSync(
	Schema.decodeUnknownEffect(
		Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThan(0)),
	)(process.argv[2]),
);
const memoryRelationshipCount = memoryRecordCount;
const memoryEventCount = memoryRecordCount * 2;
const memoryReminderCount = memoryRecordCount;
const memoryLimitBytes = 512 * 1024 * 1024;

const entityPropertiesSchema = {
	fields: {
		payload: {
			type: "string",
			label: { key: "test.payload" },
			description: "Large record payload",
		},
		peerIds: {
			type: "array",
			label: { key: "test.peers" },
			description: "Cyclic peer references",
			items: {
				type: "string",
				label: { key: "test.peer" },
				description: "Referenced record",
				reference: { required: true, kind: "entity-id" },
			},
		},
	},
} as const;

const eventPropertiesSchema = {
	fields: {
		peerIds: entityPropertiesSchema.fields.peerIds,
		notes: { type: "string", description: "Event notes", label: { key: "test.notes" } },
		frozen: { type: "number", label: { key: "test.frozen" }, description: "Frozen numeric value" },
	},
} as const;

const relationshipPropertiesSchema = {
	fields: {
		note: { type: "string", label: { key: "test.note" }, description: "Relationship note" },
		nextRelationshipId: {
			type: "string",
			label: { key: "test.next-relationship" },
			description: "Cyclic relationship reference",
			reference: { required: true, kind: "relationship-id" },
		},
	},
} as const;

const packageWithMemoryDefinitions = () => {
	const base = revisionPackage("streaming-memory", "v1", "record");
	const manifest: PluginManifest = {
		...base.manifest,
		crons: [],
		hooks: [],
		scripts: [],
		providers: [],
		workflows: [],
		operations: [],
		userBootstrap: [],
		signalSchemas: [],
		relationshipSchemas: [
			{
				slug: "linked",
				name: { key: "test.linked" },
				sourceEntitySchemaSlug: "record",
				targetEntitySchemaSlug: "record",
				propertiesSchema: relationshipPropertiesSchema,
			},
		],
		entitySchemas: [
			{
				icon: "box",
				slug: "record",
				name: { key: "test.record" },
				propertiesSchema: entityPropertiesSchema,
				eventSchemas: [
					{
						slug: "observed",
						name: { key: "test.observed" },
						propertiesSchema: eventPropertiesSchema,
					},
				],
			},
		],
	};
	const catalogs = manifestCatalogs(manifest);
	return {
		...base,
		manifest,
		catalogs,
		scripts: [],
		contentHash: pluginContentHash(manifest, catalogs),
	};
};

const dependencies = Layer.mergeAll(
	FoldMarks.layer,
	AuthRepository.layer,
	EventsRepository.layer,
	EntitiesRepository.layer,
	RemindersRepository.layer,
	AssistantRepository.layer,
	SavedViewsRepository.layer,
	AutomationsRepository.layer,
	IntegrationsRepository.layer,
	PublicationsRepository.layer,
	TranslationsRepository.layer,
	RelationshipsRepository.layer,
	PageAuthoringRepository.layer,
	CalendarSourcesRepository.layer,
	AssistantProviderRepository.layer,
	PluginInstallationRepository.layer,
).pipe(Layer.provide(makeAppConfigLayer()));

const services = Layer.mergeAll(
	BackupExportSnapshot.layer,
	BackupRestoreWriter.layer.pipe(Layer.provideMerge(BackupStaging.layer)),
	BackupsRepository.layer,
).pipe(
	Layer.provideMerge(dependencies),
	Layer.provideMerge(revisionDatabaseLayer),
	Layer.provideMerge(BunFileSystem.layer),
	Layer.provide(
		Layer.mock(ManagedAssetsService, { verifyManagedAssetOwnership: () => Effect.succeed([]) }),
	),
);

const seedMemoryRecords = (session: DatabaseSession["Service"], pluginId: string) =>
	session.run((db) =>
		db.execute(sql`
			insert into ${tables.entity} (
				id, user_id, name, entity_schema_slug, entity_schema_plugin_id, properties
			)
			select
				'memory-entity-' || lpad(source.n::text, 5, '0'),
				${sourceUserId},
				'Memory record ' || source.n,
				'record',
				${pluginId},
				jsonb_build_object(
					'payload', repeat('x', 16384),
					'peerIds', jsonb_build_array(
						'memory-entity-' || lpad((source.n % ${memoryRecordCount} + 1)::text, 5, '0')
					)
				)
			from generate_series(1, ${memoryRecordCount}) as source(n)
		`),
	);

const seedMemoryRelationships = (session: DatabaseSession["Service"], pluginId: string) =>
	session.run((db) =>
		db.execute(sql`
			insert into ${tables.relationship} (
				id, user_id, relationship_schema_slug, relationship_schema_plugin_id,
				source_entity_id, target_entity_id, properties
			)
			select
				'memory-relationship-' || lpad(source.n::text, 5, '0'),
				${sourceUserId},
				'linked',
				${pluginId},
				'memory-entity-' || lpad(source.n::text, 5, '0'),
				'memory-entity-' || lpad((source.n % ${memoryRecordCount} + 1)::text, 5, '0'),
				jsonb_build_object(
					'nextRelationshipId',
						'memory-relationship-' || lpad((source.n % ${memoryRelationshipCount} + 1)::text, 5, '0'),
					'note', repeat('r', 2048)
				)
			from generate_series(1, ${memoryRelationshipCount}) as source(n)
		`),
	);

const seedMemoryEvents = (session: DatabaseSession["Service"], pluginId: string) =>
	session.run((db) =>
		db.execute(sql`
			insert into ${tables.event} (
				id, user_id, entity_id, event_schema_slug, event_schema_plugin_id,
				occurred_at, properties
			)
			select
				'memory-event-' || lpad(source.n::text, 5, '0'),
				${sourceUserId},
				'memory-entity-' || lpad((((source.n - 1) / 2) + 1)::text, 5, '0'),
				'observed',
				${pluginId},
				'2026-10-01T00:00:00.000Z'::timestamptz,
				jsonb_build_object(
					'frozen', 12.5,
					'notes', repeat('e', 4096),
					'peerIds', jsonb_build_array(
						'memory-entity-' || lpad(((((source.n - 1) / 2) + 1) % ${memoryRecordCount} + 1)::text, 5, '0')
					)
				)
			from generate_series(1, ${memoryEventCount}) as source(n)
		`),
	);

const seedMemoryReminders = (session: DatabaseSession["Service"]) =>
	session.run((db) =>
		db.execute(sql`
			insert into ${tables.reminder} (
				id, user_id, state, reason, message, entity_title, entity_id,
				parent_entity_id, replacement_id
			)
			select
				'memory-reminder-' || lpad(source.n::text, 5, '0'),
				${sourceUserId},
				'cancelled',
				'cancelled',
				repeat('m', 2048),
				'Memory record ' || source.n,
				'memory-entity-' || lpad(source.n::text, 5, '0'),
				'memory-entity-' || lpad((source.n % ${memoryRecordCount} + 1)::text, 5, '0'),
				'memory-reminder-' || lpad((source.n % ${memoryReminderCount} + 1)::text, 5, '0')
			from generate_series(1, ${memoryReminderCount}) as source(n)
		`),
	);

BunRuntime.runMain(
	Effect.scoped(
		Effect.flatMap(Layer.build(services), (context) =>
			Effect.gen(function* () {
				yield* reportProcessMemory("ready");
				const session = yield* DatabaseSession;
				const installations = yield* PluginInstallationRepository;
				const plugins = yield* PluginRepository;
				const pluginId = yield* session.transaction(
					Effect.gen(function* () {
						yield* plugins.lockIngestion();
						const id = yield* plugins.persist(packageWithMemoryDefinitions(), {
							ownerId: null,
							scope: "system",
						});
						yield* plugins.resolveEnvironmentConfigs();
						return id;
					}),
				);
				yield* installations.provisionSystemInstallationsForUser(sourceUserId);
				yield* installations.provisionSystemInstallationsForUser(targetUserId);
				yield* seedMemoryRecords(session, pluginId);
				yield* seedMemoryRelationships(session, pluginId);
				yield* seedMemoryEvents(session, pluginId);
				yield* seedMemoryReminders(session);

				yield* reportProcessMemory("seeded");
				const runs = yield* BackupsRepository;
				const staging = yield* BackupStaging;
				const exportRun = yield* runs.createRun({ kind: "export", userId: sourceUserId });
				const restoreRun = yield* runs.createRun({ kind: "restore", userId: targetUserId });
				assert.notEqual(
					yield* runs.markRunRunning({ runId: exportRun.id, userId: sourceUserId }),
					null,
				);
				assert.notEqual(
					yield* runs.markRunRunning({ userId: targetUserId, runId: restoreRun.id }),
					null,
				);
				yield* staging.begin(exportRun.id);
				yield* Effect.addFinalizer(() => staging.cleanup(exportRun.id).pipe(Effect.orDie));
				yield* staging.begin(restoreRun.id);
				yield* Effect.addFinalizer(() => staging.cleanup(restoreRun.id).pipe(Effect.orDie));

				const fs = yield* FileSystem.FileSystem;
				const directory = yield* fs.makeTempDirectoryScoped();
				const eventsPath = `${directory}/snapshot`;
				const snapshot = yield* session.transaction(
					Effect.gen(function* () {
						yield* session.run((db) =>
							db.execute(sql`set transaction isolation level repeatable read`),
						);
						return yield* (yield* BackupExportSnapshot).prepareExportSnapshot(
							sourceUserId,
							eventsPath,
							exportRun.id,
						);
					}),
				);
				yield* reportProcessMemory("snapshot");
				const archivePath = `${directory}/backup.zip`;
				yield* Stream.run(
					createArchiveStream({
						assets: [],
						records: snapshot.records,
						redactions: snapshot.redactions,
						appVersion: "streaming-memory-test",
						createdAt: "2026-10-01T00:00:00.000Z",
						archiveId: "streaming-memory-regression",
						requiredPlugins: snapshot.requiredPlugins,
						sections: snapshot.sections.map((section) => ({
							path: section.path,
							count: section.count,
							bytes: section.bytes,
							sha256: section.sha256,
							chunks: Stream.toAsyncIterable(fs.stream(section.filePath)),
						})),
					}),
					fs.sink(archivePath),
				);
				assert.notEqual(
					yield* session.transaction(
						runs.completeRun({ runId: exportRun.id, userId: sourceUserId }),
					),
					null,
				);

				yield* reportProcessMemory("archive");
				const validated = yield* validateArchiveStream(fs.stream(archivePath), { directory });
				yield* reportProcessMemory("validated");
				const writer = yield* BackupRestoreWriter;
				const pluginIds = yield* writer.assertRequiredPlugins(validated.manifest.requiredPlugins);
				const definitions = yield* (yield* DefinitionRepository).getUserSnapshot(targetUserId, {
					listed: true,
				});
				yield* writer.stageArchive(
					restoreRun.id,
					validated.records,
					validated.sections,
					pluginIds,
					definitions,
				);
				yield* reportProcessMemory("staged");
				yield* writer.preflightArchive(
					restoreRun.id,
					validated.records,
					pluginIds,
					definitions,
					validated.manifest.requiredPlugins,
				);
				yield* session.transaction(
					Effect.gen(function* () {
						yield* session.acquireUserWriteLock(targetUserId);
						yield* writer.restoreArchive(
							targetUserId,
							restoreRun.id,
							validated.records,
							pluginIds,
							definitions,
							new Map(),
						);
						assert.equal(
							(yield* runs.completeRun({ userId: targetUserId, runId: restoreRun.id }))?.status,
							"completed",
						);
					}),
				);

				yield* reportProcessMemory("restored");
				const [counts] = yield* session.run((db) =>
					db.execute<{
						events: number;
						entities: number;
						reminders: number;
						relationships: number;
						reusedEntityIds: number;
						missingReminderReferences: number;
						missingRelationshipReferences: number;
					}>(
						sql`
							select
								(select count(*)::integer from ${tables.entity} where user_id = ${targetUserId}) as entities,
								(select count(*)::integer from ${tables.relationship} where user_id = ${targetUserId}) as relationships,
								(select count(*)::integer from ${tables.event} where user_id = ${targetUserId}) as events,
								(select count(*)::integer from ${tables.reminder} where user_id = ${targetUserId}) as reminders,
								(
									select count(*)::integer
									from ${tables.entity} as source
									inner join ${tables.entity} as restored on restored.id = source.id
									where source.user_id = ${sourceUserId} and restored.user_id = ${targetUserId}
								) as "reusedEntityIds",
								(
									select count(*)::integer
									from ${tables.relationship} as relationship
									left join ${tables.relationship} as next_relationship
										on next_relationship.id = relationship.properties->>'nextRelationshipId'
										and next_relationship.user_id = relationship.user_id
									left join ${tables.entity} as source_entity
										on source_entity.id = relationship.source_entity_id
										and source_entity.user_id = relationship.user_id
									left join ${tables.entity} as target_entity
										on target_entity.id = relationship.target_entity_id
										and target_entity.user_id = relationship.user_id
									where relationship.user_id = ${targetUserId}
										and (next_relationship.id is null or source_entity.id is null or target_entity.id is null)
								) as "missingRelationshipReferences",
								(
									select count(*)::integer
									from ${tables.reminder} as reminder
									left join ${tables.reminder} as replacement
										on replacement.id = reminder.replacement_id
										and replacement.user_id = reminder.user_id
									left join ${tables.entity} as entity
										on entity.id = reminder.entity_id and entity.user_id = reminder.user_id
									left join ${tables.entity} as parent
										on parent.id = reminder.parent_entity_id and parent.user_id = reminder.user_id
									where reminder.user_id = ${targetUserId}
										and (replacement.id is null or entity.id is null or parent.id is null)
								) as "missingReminderReferences"
						`,
						"objects",
					),
				);
				assert.deepEqual(counts, {
					reusedEntityIds: 0,
					events: memoryEventCount,
					entities: memoryRecordCount,
					missingReminderReferences: 0,
					reminders: memoryReminderCount,
					missingRelationshipReferences: 0,
					relationships: memoryRelationshipCount,
				});

				const [firstEvent] = yield* session.run((db) =>
					db.execute<{ frozen: number; peerId: string; peerIsDestination: boolean }>(
						sql`
							select
								(event.properties->>'frozen')::double precision as frozen,
								event.properties->'peerIds'->>0 as "peerId",
								exists (
									select 1 from ${tables.entity} as peer
									where peer.id = event.properties->'peerIds'->>0
										and peer.user_id = ${targetUserId}
								) as "peerIsDestination"
							from ${tables.event} as event
							where event.user_id = ${targetUserId} and event.event_schema_slug = 'observed'
							order by event.id
							limit 1
						`,
						"objects",
					),
				);
				assert.equal(firstEvent?.frozen, 12.5);
				assert.equal(firstEvent.peerIsDestination, true);
				assert.notEqual(firstEvent.peerId, "memory-entity-00002");

				yield* staging.cleanup(exportRun.id);
				yield* staging.cleanup(restoreRun.id);
				const [staged] = yield* session.run((db) =>
					db.execute<{ runs: number; records: number; referenceRows: number }>(
						sql`
							select
								(select count(*)::integer from ${tables.backupStagingRun} where id in (${exportRun.id}, ${restoreRun.id})) as runs,
								(select count(*)::integer from ${tables.backupStagingRecord} where run_id in (${exportRun.id}, ${restoreRun.id})) as records,
								(select count(*)::integer from ${tables.backupStagingReference} where run_id in (${exportRun.id}, ${restoreRun.id})) as "referenceRows"
						`,
						"objects",
					),
				);
				assert.deepEqual(staged, { runs: 0, records: 0, referenceRows: 0 });

				const memory = yield* reportProcessMemory("complete");
				assert.ok(
					memory.peakRssBytes < memoryLimitBytes,
					`Peak RSS ${memory.peakRssBytes} exceeds ${memoryLimitBytes} bytes`,
				);
			}).pipe(Effect.provide(context)),
		),
	),
);
