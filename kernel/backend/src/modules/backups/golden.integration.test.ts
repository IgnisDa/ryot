import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { PluginPackageId, SignalSchemaSlug, UserId } from "@ryot-io/contract/schema/brands";
import { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { manifestCatalogs } from "@ryot-io/contract/testing";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import { ascending, column, document, field, rows, table } from "@ryot-io/ryotql";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { and, eq, sql } from "drizzle-orm";
import { Context, Effect, FileSystem, Layer, Ref, Stream } from "effect";

import { LifecycleWriteGuard } from "#modules/accounts/auth/lifecycle-write-guard";
import { AuthRepository } from "#modules/accounts/auth/repository";
import { ManagedAssetsService } from "#modules/assets/storage/managed-assets";
import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { UploadIntentsService } from "#modules/assets/uploads/intents";
import { AutomationsRepository } from "#modules/automations/repository";
import { DefinitionRepository } from "#modules/definitions/repository";
import { FoldMarks } from "#modules/derived-values/marks";
import { PluginCatalogInvalidator } from "#modules/plugins/catalog/events";
import { PluginInstallationRepository } from "#modules/plugins/installations/repository";
import { PluginBackupRestoreLive } from "#modules/plugins/layer";
import { pluginContentHash } from "#modules/plugins/packages/pipeline";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
} from "#modules/plugins/packages/revision.test-support";
import { fixturePluginSource } from "#modules/plugins/source.test-support";
import { SavedViewsRepository } from "#modules/saved-views/repository";
import { ServerRelease } from "#platform/build-info";
import { DatabaseSession } from "#platform/db/session";
import { JobQueue } from "#platform/jobs/queue";
import { missingObject } from "#platform/storage/errors";
import { HmacSigner } from "#platform/storage/hmac-signer";
import { LocalStorageService } from "#platform/storage/local-storage";
import { S3Service } from "#platform/storage/s3";
import { SignedTickets } from "#platform/storage/signed-tickets";
import { TransientValues } from "#platform/transient-values";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";

import { validateArchiveStream } from "./archive/archive";
import { ExportBackupOperations, ExportBackupOperationsLive } from "./export/job";
import { BackupExportSnapshotLive, BackupRestoreWriterLive } from "./layer";
import { BackupAccountCleanliness } from "./restore/account-cleanliness";
import {
	BackupRestoreError,
	RestoreBackupOperations,
	RestoreBackupOperationsLive,
} from "./restore/job";
import { BackupsRepository } from "./runs/repository";
import { BackupStaging } from "./staging";

/**
 * The golden backup is an account exported by Ryot 11.0.0. Restoring it proves that every later
 * release still reads what 11.0.0 wrote; see the backups README before regenerating it.
 */
const goldenRelease = "11.0.0";
const goldenPath = Bun.fileURLToPath(new URL(`./fixtures/${goldenRelease}.zip`, import.meta.url));
const writeGolden = Bun.env["RYOT_WRITE_GOLDEN_BACKUP"] === "1";
const owner = UserId.make("owner");
const readAt = new Date("2026-10-01T09:30:00.000Z");
const localTempDir = `/tmp/ryot-backup-golden-${crypto.randomUUID()}`;

const readingManifest: PluginManifest = {
	crons: [],
	hooks: [],
	scripts: [],
	workflows: [],
	providers: [],
	operations: [],
	savedViews: [],
	signalSchemas: [],
	userBootstrap: [],
	importSources: [],
	httpRateLimits: [],
	calendarSources: [],
	integrationProviders: [],
	ryotRelease: goldenRelease,
	configSchema: { fields: {}, unknownKeys: "strict" },
	metadata: {
		icon: "book",
		version: "1.0.0",
		name: { key: "reading.name" },
		description: { key: "reading.description" },
		packageId: PluginPackageId.make("golden/reading"),
	},
	relationshipSchemas: [
		{
			slug: "sequel",
			sourceEntitySchemaSlug: "book",
			targetEntitySchemaSlug: "book",
			name: { key: "reading.sequel" },
			propertiesSchema: { fields: {} },
		},
	],
	entitySchemas: [
		{
			icon: "book",
			slug: "book",
			name: { key: "reading.book" },
			propertiesSchema: {
				fields: {
					pages: { type: "integer", description: "Pages", label: { key: "reading.pages" } },
				},
			},
			eventSchemas: [
				{
					slug: "read",
					name: { key: "reading.read" },
					propertiesSchema: {
						fields: {
							rating: { type: "number", description: "Rating", label: { key: "reading.rating" } },
						},
					},
				},
			],
		},
	],
};

const seedKernelDefinitions = Effect.gen(function* () {
	const definitions = yield* DefinitionRepository;
	yield* (yield* DatabaseSession).transaction(
		definitions.replaceKernelDefinitions(kernelDefinitionSource()),
	);
});

// A new account starts with the default subscription to every active kernel signal.
const provisionAccount = Effect.fnUntraced(function* (userId: UserId) {
	yield* (yield* DatabaseSession).run((db) =>
		db
			.insert(tables.user)
			.values({ id: userId, name: userId, email: `${userId}@example.test` })
			.onConflictDoNothing(),
	);
	const automations = yield* AutomationsRepository;
	for (const { slug, catalogState } of kernelDefinitionSource().signalSchemas) {
		if (catalogState === "active") {
			yield* automations.insertNotificationSubscription({
				userId,
				metadata: null,
				isActive: true,
				signalSchemaPluginId: null,
				signalSchemaSlug: SignalSchemaSlug.make(slug),
			});
		}
	}
});

const shelf = table("entity", "book");

const seedGoldenAccount = Effect.gen(function* () {
	yield* seedKernelDefinitions;
	yield* provisionAccount(owner);
	const catalogs = manifestCatalogs(readingManifest);
	const { pluginId } = yield* installRevisionPackage(
		{
			catalogs,
			scripts: [],
			manifest: readingManifest,
			source: fixturePluginSource,
			recordedManifest: readingManifest,
			contentHash: pluginContentHash(fixturePluginSource.hash, readingManifest, catalogs),
		},
		owner,
	);
	const session = yield* DatabaseSession;
	yield* session.run((db) =>
		db
			.update(tables.user)
			.set({
				name: "Golden Reader",
				pluginPublisher: "golden",
				preferences: {
					weekStart: null,
					ratingScale: "five",
					interfaceLocale: null,
					contentLanguage: null,
					disableIntegrations: false,
					reportingTimeZone: TimeZone.make("Asia/Tokyo"),
				},
			})
			.where(eq(tables.user.id, owner)),
	);
	yield* session.run((db) =>
		db.insert(tables.entity).values([
			{
				userId: owner,
				name: "The Hobbit",
				id: "golden-hobbit",
				entitySchemaSlug: "book",
				properties: { pages: 310 },
				entitySchemaPluginId: pluginId,
			},
			{
				userId: owner,
				id: "golden-fellowship",
				entitySchemaSlug: "book",
				properties: { pages: 423 },
				entitySchemaPluginId: pluginId,
				name: "The Fellowship of the Ring",
			},
			{
				userId: owner,
				name: "Favourites",
				id: "golden-favourites",
				entitySchemaPluginId: null,
				entitySchemaSlug: "collection",
				properties: { description: "Books to reread" },
			},
		]),
	);
	yield* session.run((db) =>
		db.insert(tables.relationship).values([
			{
				userId: owner,
				properties: {},
				id: "golden-sequel",
				sourceEntityId: "golden-hobbit",
				relationshipSchemaSlug: "sequel",
				targetEntityId: "golden-fellowship",
				relationshipSchemaPluginId: pluginId,
			},
			{
				userId: owner,
				id: "golden-member",
				properties: { rank: 0 },
				sourceEntityId: "golden-hobbit",
				relationshipSchemaPluginId: null,
				relationshipSchemaSlug: "member-of",
				targetEntityId: "golden-favourites",
			},
		]),
	);
	yield* session.run((db) =>
		db
			.insert(tables.event)
			.values({
				userId: owner,
				id: "golden-read",
				occurredAt: readAt,
				eventSchemaSlug: "read",
				entityId: "golden-hobbit",
				properties: { rating: 4.5 },
				eventSchemaPluginId: pluginId,
			}),
	);
	yield* session.run((db) =>
		db
			.insert(tables.savedView)
			.values({
				icon: "book",
				slug: "shelf",
				name: "Shelf",
				userId: owner,
				id: "golden-shelf",
				renderer: { kind: "kernel", name: "results-table" },
				settings: {
					pageSize: 50,
					sourceName: "shelf",
					rowKeyFields: ["id"],
					entityLink: { entityIdField: "id" },
					columns: [{ field: "name", label: "Title", displayKind: "text" }],
				},
				dataSources: document({
					shelf: rows(shelf, {
						orderBy: [ascending(column(shelf, "name"))],
						fields: [field("id", column(shelf, "id")), field("name", column(shelf, "name"))],
					}),
				}),
			}),
	);
	yield* session.run((db) =>
		db
			.insert(tables.reminder)
			.values({
				userId: owner,
				state: "cancelled",
				reason: "cancelled",
				id: "golden-reminder",
				entityTitle: "The Hobbit",
				entityId: "golden-hobbit",
				message: "Lend it to Sam",
			}),
	);
});

const writeGoldenFixture = Effect.fnUntraced(function* (archive: Uint8Array) {
	const fs = yield* FileSystem.FileSystem;
	if (yield* fs.exists(goldenPath)) {
		return yield* Effect.die(
			new Error(`Delete ${goldenPath} first; the golden backup is only replaced on purpose`),
		);
	}
	return yield* fs.writeFile(goldenPath, archive);
});

const exportedArchive = Effect.fnUntraced(function* () {
	const runs = yield* BackupsRepository;
	const run = yield* runs.createRun({ userId: owner, kind: "export" });
	assert(run);
	const operations = yield* ExportBackupOperations;
	assert(yield* operations.begin({ userId: owner, runId: run.id }));
	yield* operations.build({ userId: owner, runId: run.id });
	return yield* (yield* GoldenStorage).exported;
});

const restoreGolden = Effect.fnUntraced(function* (userId: UserId) {
	yield* provisionAccount(userId);
	const runs = yield* BackupsRepository;
	const run = yield* runs.createRun({ userId, kind: "restore" });
	assert(run);
	assert(yield* runs.markRunRunning({ userId, runId: run.id }));
	const payload = { userId, runId: run.id, uploadToken: "golden" };
	yield* (yield* RestoreBackupOperations).restore(payload, { key: "golden", intentId: "golden" });
	return run.id;
});

class GoldenStorage extends Context.Service<
	GoldenStorage,
	{ readonly exported: Effect.Effect<Uint8Array> }
>()("@ryot-io/kernel-backend/modules/backups/golden.integration.test/GoldenStorage") {}

const storageLayer = Layer.unwrap(
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const exported = yield* Ref.make(new Uint8Array());
		return Layer.merge(
			Layer.succeed(GoldenStorage, { exported: Ref.get(exported) }),
			Layer.mock(ObjectStorageService, {
				deleteObject: () => Effect.void,
				permanentStorageProvider: Effect.succeed("local" as const),
				openObject: () =>
					Effect.succeed(fs.stream(goldenPath).pipe(Stream.mapError(() => missingObject()))),
				writeObject: (_locator, stream) =>
					Stream.runCollect(stream).pipe(
						Effect.flatMap((chunks) => Ref.set(exported, Buffer.concat([...chunks]))),
						Effect.orDie,
					),
			}),
		);
	}),
);

const goldenLayer = Layer.mergeAll(
	ExportBackupOperationsLive.pipe(Layer.provide(BackupExportSnapshotLive)),
	RestoreBackupOperationsLive.pipe(
		Layer.provide(
			Layer.mergeAll(
				BackupRestoreWriterLive,
				PluginBackupRestoreLive,
				FoldMarks.layer,
				PluginCatalogInvalidator.layer,
				Layer.mock(UploadIntentsService)({}),
				Layer.mock(ManagedAssetsService)({}),
				BackupAccountCleanliness.layer.pipe(
					Layer.provide(
						Layer.mergeAll(
							AuthRepository.layer,
							DefinitionRepository.layer,
							SavedViewsRepository.layer,
							AutomationsRepository.layer,
							PluginInstallationRepository.layer,
						),
					),
				),
			),
		),
	),
).pipe(
	Layer.provideMerge(storageLayer),
	Layer.provideMerge(
		Layer.mergeAll(
			JobQueue.layer,
			BackupStaging.layer,
			BackupsRepository.layer,
			AutomationsRepository.layer,
		),
	),
	Layer.provideMerge(
		Layer.mergeAll(
			LifecycleWriteGuard.layer,
			S3Service.layer,
			TransientValues.layer,
			Layer.merge(LocalStorageService.layer, SignedTickets.layer).pipe(
				Layer.provideMerge(HmacSigner.layer),
			),
		),
	),
	Layer.provideMerge(revisionDatabaseLayer),
	Layer.provideMerge(
		Layer.merge(makeAppConfigLayer({ fileStorage: { localTempDir } }), BunServices.layer),
	),
);

layer(goldenLayer)((test) => {
	test.effect(
		"exports an account with the release the server runs",
		() =>
			Effect.gen(function* () {
				yield* seedGoldenAccount;
				const archive = yield* exportedArchive().pipe(
					Effect.provideService(ServerRelease, goldenRelease),
				);
				const { manifest } = yield* validateArchiveStream(Stream.make(archive), {
					directory: localTempDir,
				}).pipe(Effect.scoped);
				expect(manifest.appVersion).toBe(goldenRelease);
				if (writeGolden) {
					yield* writeGoldenFixture(archive);
				}
			}),
		testTimeout,
	);

	test.effect(
		"restores the golden backup on its own release and on later ones, keeping its plugin's rule",
		() =>
			Effect.gen(function* () {
				yield* seedKernelDefinitions;
				const session = yield* DatabaseSession;
				for (const [userId, release, installation] of [
					[
						UserId.make("recipient"),
						goldenRelease,
						{ health: "ready", incompatibilityReason: null },
					],
					[UserId.make("later-reader"), "11.4.2", { health: "ready", incompatibilityReason: null }],
					[
						UserId.make("next-major-reader"),
						"12.0.0",
						{ health: "incompatible", incompatibilityReason: "rebuild-required" },
					],
				] as const) {
					yield* restoreGolden(userId).pipe(Effect.provideService(ServerRelease, release));
					expect(
						yield* session.run((db) =>
							db
								.select({
									health: tables.pluginInstallation.health,
									incompatibilityReason: tables.pluginInstallation.incompatibilityReason,
								})
								.from(tables.pluginInstallation)
								.where(eq(tables.pluginInstallation.userId, userId)),
						),
					).toEqual([installation]);
					const [profile] = yield* session.run((db) =>
						db
							.select({
								name: tables.user.name,
								preferences: tables.user.preferences,
								pluginPublisher: tables.user.pluginPublisher,
							})
							.from(tables.user)
							.where(eq(tables.user.id, userId)),
					);
					expect(profile).toMatchObject({
						name: "Golden Reader",
						pluginPublisher: "golden",
						preferences: { ratingScale: "five", reportingTimeZone: "Asia/Tokyo" },
					});
					const [plugin] = yield* session.run((db) =>
						db
							.select({ id: tables.plugin.id, packageId: tables.plugin.packageId })
							.from(tables.plugin)
							.where(eq(tables.plugin.ownerId, userId)),
					);
					expect(plugin?.packageId).toBe(readingManifest.metadata.packageId);
					const entities = yield* session.run((db) =>
						db
							.select({
								name: tables.entity.name,
								properties: tables.entity.properties,
								entitySchemaSlug: tables.entity.entitySchemaSlug,
							})
							.from(tables.entity)
							.where(eq(tables.entity.userId, userId))
							.orderBy(tables.entity.name),
					);
					expect(entities).toEqual([
						{
							name: "Favourites",
							entitySchemaSlug: "collection",
							properties: { description: "Books to reread" },
						},
						{
							entitySchemaSlug: "book",
							properties: { pages: 423 },
							name: "The Fellowship of the Ring",
						},
						{ name: "The Hobbit", entitySchemaSlug: "book", properties: { pages: 310 } },
					]);
					const [read] = yield* session.run((db) =>
						db
							.select({
								entityName: tables.entity.name,
								properties: tables.event.properties,
								occurredAt: tables.event.occurredAt,
							})
							.from(tables.event)
							.innerJoin(tables.entity, eq(tables.entity.id, tables.event.entityId))
							.where(
								and(eq(tables.event.userId, userId), eq(tables.event.eventSchemaSlug, "read")),
							),
					);
					expect(read).toEqual({
						occurredAt: readAt,
						entityName: "The Hobbit",
						properties: { rating: 4.5 },
					});
					const relationships = yield* session.run((db) =>
						db
							.select({ slug: tables.relationship.relationshipSchemaSlug })
							.from(tables.relationship)
							.where(eq(tables.relationship.userId, userId))
							.orderBy(tables.relationship.relationshipSchemaSlug),
					);
					expect(relationships).toEqual([{ slug: "member-of" }, { slug: "sequel" }]);
					const [reminder] = yield* session.run((db) =>
						db
							.select({ state: tables.reminder.state, message: tables.reminder.message })
							.from(tables.reminder)
							.where(eq(tables.reminder.userId, userId)),
					);
					expect(reminder).toEqual({ state: "cancelled", message: "Lend it to Sam" });
					const [view] = yield* session.run((db) =>
						db
							.select({ name: tables.savedView.name, settings: tables.savedView.settings })
							.from(tables.savedView)
							.where(and(eq(tables.savedView.userId, userId), eq(tables.savedView.slug, "shelf"))),
					);
					expect(view).toMatchObject({ name: "Shelf", settings: { sourceName: "shelf" } });
				}
			}),
		testTimeout,
	);

	test.effect(
		"asks an earlier release to update before it restores the golden backup",
		() =>
			Effect.gen(function* () {
				const userId = UserId.make("earlier-reader");
				const session = yield* DatabaseSession;
				const error = yield* restoreGolden(userId).pipe(
					Effect.provideService(ServerRelease, "10.6.3"),
					Effect.flip,
				);
				expect(error).toEqual(
					new BackupRestoreError({
						failure: { release: goldenRelease, code: "ryot-upgrade-required" },
					}),
				);
				const [entities] = yield* session.run((db) =>
					db
						.select({ count: sql<number>`count(*)::integer` })
						.from(tables.entity)
						.where(eq(tables.entity.userId, userId)),
				);
				expect(entities?.count).toBe(0);
			}),
		testTimeout,
	);
});
