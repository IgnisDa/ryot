import { describe, expect } from "bun:test";

import { BunFileSystem } from "@effect/platform-bun";
import { DbError } from "@ryot-io/contract/errors";
import { dataJsonSource } from "@ryot-io/contract/modules/imports/data-json";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import {
	definitionKey,
	definitionOwner,
	pluginPackageKey,
} from "@ryot-io/contract/modules/plugins/references";
import type { PageDraft } from "@ryot-io/contract/modules/publishing/schemas";
import {
	BackupRunId,
	EntityId,
	EntitySchemaSlug,
	IntegrationWebhookToken,
	RelationshipId,
	RelationshipSchemaSlug,
	SignalSchemaSlug,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import { manifestCatalogs } from "@ryot-io/contract/testing";
import { buildDefinitionSnapshot } from "@ryot-io/definitions/snapshot";
import { mergeManifestDefinitions } from "@ryot-io/definitions/source";
import { column, document, field, pluginId, rows, table } from "@ryot-io/ryotql";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { layer } from "@voila.dev/effect-bun-test";
import { count, eq, sql } from "drizzle-orm";
import { Effect, FileSystem, Layer, Schema, Stream } from "effect";

import { AuthRepository } from "#modules/accounts/auth/repository";
import { ApplicationsRepository } from "#modules/applications/repository";
import { ManagedAssetsService } from "#modules/assets/storage/managed-assets";
import { AutomationsRepository } from "#modules/automations/repository";
import { CalendarSourcesRepository } from "#modules/calendar-sources/repository";
import { FoldMarks } from "#modules/derived-values/marks";
import { TranslationsRepository } from "#modules/entities/localization/repository";
import { EntitiesRepository } from "#modules/entities/repository";
import { EventsRepository } from "#modules/events/repository";
import { IntegrationsRepository } from "#modules/integrations/repository";
import { PluginInstallationRepository } from "#modules/plugins/installations/repository";
import { PluginBackupRestore } from "#modules/plugins/packages/backup-restore";
import { PluginIngestionLock } from "#modules/plugins/packages/ingestion-lock";
import { normalizePluginPackage, pluginContentHash } from "#modules/plugins/packages/pipeline";
import { PluginRepository } from "#modules/plugins/packages/repository";
import {
	revisionCompiledScripts,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import type { NormalizedPlugin } from "#modules/plugins/packages/types";
import {
	fixturePluginSource,
	normalizeInMemorySource,
	withCatalogs,
} from "#modules/plugins/source.test-support";
import { RelationshipsRepository } from "#modules/relationships/repository";
import { RemindersRepository } from "#modules/reminders/repository";
import { DatabaseSession } from "#platform/db/session";
import { JobQueue } from "#platform/jobs/queue";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";

import { createArchiveStream, validateArchiveStream } from "../archive/archive";
import {
	collectExportFixtureRecords,
	collectFixtureRecords,
	emptyArchiveRecords,
} from "../archive/archive.test-support";
import { archiveError } from "../archive/error";
import {
	ArchiveEvent,
	archivePluginDefinitionContract,
	type ArchiveRecords,
} from "../archive/schemas";
import { BackupExportSnapshot } from "../export/snapshot";
import { BackupStaging } from "../staging";
import { preflightFixtureRecords, restoreFixtureRecords } from "./staging.test-support";
import { BackupRestoreWriter } from "./writer";

const manifestsByKey = (
	records: ReadonlyArray<{ readonly key: string; readonly manifest: PluginManifest }>,
) => Object.fromEntries(records.map(({ key, manifest }) => [key, stableStringify(manifest)]));

const fixedDate = new Date("2026-10-01T00:00:00.000Z");
const logicalOrderCreatedAt = {
	A: new Date("2026-09-17T00:00:00.000Z"),
	B: new Date("2026-09-18T00:00:00.000Z"),
} as const;

const itemSection = (id: string, entityId: EntityId) => ({
	id,
	entityId,
	include: [],
	keepUpdated: false,
	kind: "item" as const,
});

describe("account backup restore in PostgreSQL", () => {
	const archivedTimestamp = new Date("2026-09-16T00:00:00.000Z");

	layer(
		Layer.merge(AuthRepository.layer, AutomationsRepository.layer).pipe(
			Layer.provideMerge(revisionDatabaseLayer),
		),
	)((test) => {
		test.effect(
			"rolls back historical profile and notification subscription writes together",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const auth = yield* AuthRepository;
					const automations = yield* AutomationsRepository;
					const userId = UserId.make("recipient");
					yield* session
						.transaction(
							Effect.gen(function* () {
								expect(
									yield* auth.setPortableProfile(userId, {
										image: null,
										name: "Archived",
										pluginPublisher: null,
										preferences: {
											weekStart: null,
											interfaceLocale: null,
											contentLanguage: null,
											reportingTimeZone: UTC,
											ratingScale: "hundred",
											disableIntegrations: false,
										},
									}),
								).toBe(true);
								yield* automations.insertNotificationSubscription({
									userId,
									metadata: null,
									isActive: false,
									signalSchemaPluginId: null,
									signalSchemaSlug: SignalSchemaSlug.make("archived.signal"),
								});
								return yield* new DbError({ message: "Abort restore" });
							}),
						)
						.pipe(Effect.flip);
					const [profile] = yield* session.run((db) =>
						db
							.select({ name: tables.user.name })
							.from(tables.user)
							.where(eq(tables.user.id, userId)),
					);
					expect(profile?.name).toBe("Recipient");
					const subscriptions = yield* session.run((db) =>
						db
							.select()
							.from(tables.notificationSubscription)
							.where(eq(tables.notificationSubscription.userId, userId)),
					);
					expect(subscriptions).toEqual([]);
				}),
			testTimeout,
		);
	});

	const restoreDependencies = Layer.mergeAll(
		AuthRepository.layer,
		EventsRepository.layer,
		EntitiesRepository.layer,
		PluginRepository.layer,
		IntegrationsRepository.layer,
		AutomationsRepository.layer,
		TranslationsRepository.layer,
		RelationshipsRepository.layer,
		PluginInstallationRepository.layer,
		BackupStaging.layer,
		FoldMarks.layer,
		RemindersRepository.layer,
		CalendarSourcesRepository.layer,
	).pipe(Layer.provide(makeAppConfigLayer()));
	layer(
		BackupRestoreWriter.layer.pipe(
			Layer.provideMerge(restoreDependencies),
			Layer.provideMerge(revisionDatabaseLayer),
		),
	)((test) => {
		test.effect(
			"restores redacted required private config and historical records without automation history",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const plugins = yield* PluginRepository;
					const installations = yield* PluginInstallationRepository;
					yield* session.run((db) =>
						db.execute(
							sql`alter table plugin_installation add column if not exists user_settings jsonb not null default '{}'::jsonb`,
						),
					);
					const basePackage = revisionPackage("portable", "v1", "portable-entity");
					const primarySignal = basePackage.manifest.signalSchemas[0];
					assert(primarySignal);
					const manifest: PluginManifest = {
						...basePackage.manifest,
						signalSchemas: [
							primarySignal,
							{
								...primarySignal,
								slug: "portable.other-signal",
								name: { key: "test.other-signal" },
							},
						],
						userSettingsSchema: {
							unknownKeys: "strict",
							fields: {
								preference: {
									type: "boolean",
									label: { key: "test.preference" },
									description: "Portable plugin preference",
								},
							},
						},
						configSchema: {
							unknownKeys: "strict",
							fields: {
								unit: { type: "string", description: "Unit", label: { key: "test.unit" } },
								token: {
									secret: true,
									type: "string",
									label: { key: "test.token" },
									description: "Private token",
									validation: { required: true },
								},
							},
						},
						hooks: basePackage.manifest.hooks.map((hook) =>
							hook.slug === primarySignal.notificationHookSlug
								? {
										...hook,
										targets: [
											...hook.targets,
											{
												operation: "emit" as const,
												resource: "signal" as const,
												owner: { kind: "self" as const },
												signalSchemaSlug: "portable.other-signal",
											},
										],
									}
								: hook,
						),
					};
					const packageValue: NormalizedPlugin = {
						...basePackage,
						manifest,
						recordedManifest: manifest,
						contentHash: pluginContentHash(
							fixturePluginSource.hash,
							manifest,
							manifestCatalogs(manifest),
							basePackage.scripts,
							basePackage.compiledClient,
						),
					};
					const installedPluginId = yield* session.transaction(
						plugins.persist(packageValue, { scope: "user", ownerId: "recipient" }),
					);
					const pluginKey = pluginPackageKey({
						scope: "user",
						packageId: packageValue.manifest.metadata.packageId,
					});
					const snapshot = buildDefinitionSnapshot(
						mergeManifestDefinitions(
							{
								savedViews: [],
								signalSchemas: [],
								entitySchemas: [],
								calendarSources: [],
								relationshipSchemas: [],
							},
							[{ id: installedPluginId, manifest: packageValue.manifest }],
						),
					);
					const timestamp = "2026-09-16T00:00:00.000Z";
					const records: ArchiveRecords = {
						reminders: [],
						foldValues: [],
						integrations: [],
						privatePlugins: [],
						entityDependencies: [],
						calendarSourceOverrides: [],
						notificationSubscriptions: [
							{
								metadata: null,
								isActive: false,
								signalSchemaPluginKey: pluginKey,
								signalSchemaSlug: "portable.signal",
							},
						],
						profile: {
							image: null,
							name: "Restored",
							pluginPublisher: null,
							preferences: {
								weekStart: null,
								interfaceLocale: null,
								contentLanguage: null,
								reportingTimeZone: UTC,
								ratingScale: "hundred",
								disableIntegrations: false,
							},
						},
						relationships: [
							{
								scope: "user",
								properties: {},
								createdAt: timestamp,
								id: "restored-relationship",
								sourceEntityId: "restored-entity",
								targetEntityId: "restored-entity",
								relationshipSchemaPluginKey: pluginKey,
								relationshipSchemaSlug: "portable-link",
							},
						],
						entities: [
							{
								properties: {},
								provider: null,
								externalId: null,
								populatedAt: null,
								createdAt: timestamp,
								updatedAt: timestamp,
								id: "restored-entity",
								name: "Restored entity",
								entitySchemaPluginKey: pluginKey,
								entitySchemaSlug: "portable-entity",
							},
						],
						installations: [
							{
								sortOrder: 1,
								healthReason: null,
								hiddenIntent: false,
								isInitialized: true,
								createdAt: timestamp,
								updatedAt: timestamp,
								packageKey: pluginKey,
								lifecycleIntent: "ready",
								config: { unit: "metric" },
								incompatibilityReason: null,
								configuredSecretPaths: ["/token"],
								userSettings: { preference: true },
							},
						],
					};
					const archivedEvents = {
						count: 1,
						sha256: "unused",
						read: () =>
							Stream.make({
								properties: {},
								id: "restored-event",
								createdAt: timestamp,
								updatedAt: timestamp,
								sessionEntityId: null,
								occurredAt: timestamp,
								orderKey: "logical-order",
								eventSchemaSlug: "changed",
								entityId: "restored-entity",
								eventSchemaPluginKey: pluginKey,
								orderCreatedAt: "2026-09-17T00:00:00.000Z",
							}),
					};
					yield* restoreFixtureRecords(
						UserId.make("recipient"),
						records,
						new Map(),
						archivedEvents,
						new Map([[pluginKey, installedPluginId]]),
						snapshot,
					);
					const restoredInstallation = yield* installations.findByUserAndPlugin(
						UserId.make("recipient"),
						installedPluginId,
					);
					assert(restoredInstallation?.activeConfigRevisionId);
					const activeConfigRevisionId = restoredInstallation.activeConfigRevisionId;
					expect(restoredInstallation).toMatchObject({
						isHidden: true,
						isInitialized: true,
						health: "needs-configuration",
					});
					expect(restoredInstallation.config).toEqual({ unit: "metric" });
					const [restoredUserSettings] = yield* session.run((db) =>
						db
							.select({ userSettings: tables.pluginInstallation.userSettings })
							.from(tables.pluginInstallation)
							.where(eq(tables.pluginInstallation.id, restoredInstallation.id)),
					);
					expect(restoredUserSettings?.userSettings).toEqual({ preference: true });
					const [configRevision] = yield* session.run((db) =>
						db
							.select()
							.from(tables.pluginConfigRevision)
							.where(eq(tables.pluginConfigRevision.id, activeConfigRevisionId)),
					);
					const [encryptionKey] = yield* session.run((db) =>
						db.select().from(tables.pluginConfigEncryptionKey),
					);
					assert(configRevision?.encryptedPayload);
					assert(encryptionKey);
					expect(configRevision.encryptionKeyId).toBe(encryptionKey.id);
					expect(new TextDecoder().decode(configRevision.encryptedPayload)).not.toContain("metric");
					expect(records.installations[0]?.config).not.toHaveProperty("token");
					expect(records.installations[0]).not.toHaveProperty("activeConfigRevisionId");
					expect(
						yield* session.run((db) => db.select().from(tables.pluginConfigRevision)),
					).toHaveLength(1);
					const subscriptions = yield* session.run((db) =>
						db
							.select()
							.from(tables.notificationSubscription)
							.where(eq(tables.notificationSubscription.userId, "recipient")),
					);
					expect(
						subscriptions
							.map(({ isActive, signalSchemaSlug }) => ({ isActive, signalSchemaSlug }))
							.sort((left, right) =>
								compareCodeUnits(left.signalSchemaSlug, right.signalSchemaSlug),
							),
					).toEqual([
						{ isActive: true, signalSchemaSlug: "portable.other-signal" },
						{ isActive: false, signalSchemaSlug: "portable.signal" },
					]);
					for (const tableName of [
						tables.automationTrigger,
						tables.automationTriggerRecipient,
						tables.scriptRun,
					]) {
						const [row] = yield* session.run((db) => db.select({ count: count() }).from(tableName));
						expect(row?.count).toBe(0);
					}
				}),
			testTimeout,
		);
		test.effect(
			"does not overwrite a shared system entity from a user backup snapshot",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const plugins = yield* PluginRepository;
					const writer = yield* BackupRestoreWriter;
					const entities = yield* EntitiesRepository;
					const base = revisionPackage("shared", "v1", "bottle");
					const normalized = normalizePluginPackage(
						yield* normalizeInMemorySource(
							withCatalogs({
								manifest: base.manifest,
								compiledScripts: revisionCompiledScripts(base.manifest, "v1"),
							}),
						),
					);
					const packageId = normalized.manifest.metadata.packageId;
					const id = yield* session.transaction(
						plugins.persist(normalized, { ownerId: null, scope: "system" }),
					);
					const provider = yield* plugins.resolveProviderBySlugs({
						pluginId: id,
						providerSlug: "shared-provider",
					});
					assert(provider);
					const [global] = yield* session.transaction(
						entities.insertMany([
							{
								name: "Shared",
								scope: "global",
								populatedAt: null,
								providerId: provider.id,
								entitySchemaPluginId: id,
								createdAt: archivedTimestamp,
								updatedAt: archivedTimestamp,
								externalId: "shared-external",
								id: EntityId.make(yield* randomUuid),
								properties: { kind: "one", name: "Shared" },
								entitySchemaSlug: EntitySchemaSlug.make("bottle"),
							},
						]),
					);
					assert(global);
					const globalId = global.id;
					const before = yield* entities.listGlobalEntitiesByIdsForBackup([globalId]);
					const key = pluginPackageKey({ packageId, scope: "system" });
					const records: ArchiveRecords = {
						...emptyArchiveRecords(),
						entityDependencies: [
							{
								translations: [],
								kind: "snapshot",
								populatedAt: null,
								id: "archived-shared",
								entitySchemaSlug: "bottle",
								entitySchemaPluginKey: key,
								name: "Untrusted overwrite",
								externalId: "shared-external",
								createdAt: archivedTimestamp.toISOString(),
								updatedAt: archivedTimestamp.toISOString(),
								properties: { kind: "one", name: "Untrusted overwrite" },
								provider: { pluginKey: key, providerSlug: "shared-provider" },
								identity: { pluginKey: key, kind: "provider", providerSlug: "shared-provider" },
							},
						],
					};
					const definitions = buildDefinitionSnapshot(
						mergeManifestDefinitions(
							{
								savedViews: [],
								entitySchemas: [],
								signalSchemas: [],
								calendarSources: [],
								relationshipSchemas: [],
							},
							[{ id, manifest: normalized.manifest }],
						),
					);
					const required = [
						{
							packageId,
							version: "v1",
							slug: "shared",
							contentHash: normalized.contentHash,
							definitionContract: archivePluginDefinitionContract(normalized.manifest),
						},
					];
					const mapped = yield* writer.assertRequiredPlugins(required);
					const events = { count: 0, sha256: "", read: () => Stream.empty };
					yield* preflightFixtureRecords(
						UserId.make("recipient"),
						records,
						events,
						mapped,
						definitions,
						required,
					);
					const [plugin] = required;
					assert(plugin);
					const archived = {
						...plugin,
						definitionContract: { ...plugin.definitionContract, providers: [] },
					};
					assertExitFails(
						yield* Effect.exit(
							preflightFixtureRecords(
								UserId.make("recipient"),
								records,
								events,
								mapped,
								definitions,
								[archived],
							),
						),
						archiveError(
							"invalid_entry",
							"Backup provider provenance is not declared by the owner of 'bottle'",
						),
					);
					yield* restoreFixtureRecords(
						UserId.make("recipient"),
						records,
						new Map(),
						events,
						mapped,
						definitions,
					);
					expect(yield* entities.listGlobalEntitiesByIdsForBackup([globalId])).toEqual(before);
				}),
			testTimeout,
		);
	});
	for (const mode of ["partial-quarantine", "destination-conflict"] as const) {
		layer(
			Layer.mergeAll(
				BackupRestoreWriter.layer,
				PluginBackupRestore.layer,
				BackupExportSnapshot.layer,
			).pipe(
				Layer.provideMerge(restoreDependencies),
				Layer.provideMerge(JobQueue.layer),
				Layer.provideMerge(revisionDatabaseLayer),
				Layer.provideMerge(BunFileSystem.layer),
				Layer.provide(
					Layer.merge(
						Layer.mock(ManagedAssetsService, {
							verifyManagedAssetOwnership: () => Effect.succeed([]),
						}),
						Layer.mock(PluginIngestionLock)({
							reservedSystemPackageIds: () => Effect.succeed(new Set()),
						}),
					),
				),
			),
		)((test) => {
			test.effect(
				`round-trips equal-name private packages with ${mode} through production archives`,
				() =>
					Effect.gen(function* () {
						const session = yield* DatabaseSession;
						const plugins = yield* PluginRepository;
						const events = yield* EventsRepository;
						const entities = yield* EntitiesRepository;
						const integrations = yield* IntegrationsRepository;
						const relationships = yield* RelationshipsRepository;
						const calendarSources = yield* CalendarSourcesRepository;
						const installations = yield* PluginInstallationRepository;
						const automations = yield* AutomationsRepository;
						const sourceUser = UserId.make("owner");
						const destinationUser = UserId.make("recipient");
						const sources: Array<{
							readonly sourceId: string;
							readonly entityId: EntityId;
							readonly packageValue: NormalizedPlugin;
						}> = [];
						for (const label of ["A", "B"]) {
							const base = revisionPackage("whiskey", "v1", "bottle");
							const authoredEntity = table("entity", "owned");
							const authoredQuery = document({
								records: rows(authoredEntity, {
									fields: [
										field("id", column(authoredEntity, "id")),
										field("owner", pluginId({ kind: "self" })),
									],
								}),
							});
							const noteSettings = {
								fields: {
									note: {
										type: "string" as const,
										description: "Opaque note",
										label: { key: "test.note" },
									},
								},
							};
							const manifest: PluginManifest = {
								...base.manifest,
								metadata: { ...base.manifest.metadata, name: { key: "test.whiskey" } },
								savedViews: [
									{
										icon: "box",
										sortOrder: 0,
										arguments: {},
										slug: "all-bottles",
										dataSources: authoredQuery,
										name: { key: "test.all-bottles" },
										renderer: { kind: "kernel", name: "results-table" },
										settings: {
											pageSize: 50,
											entityLink: null,
											rowKeyFields: ["id"],
											sourceName: "records",
											columns: [
												{ field: "owner", displayKind: "text", label: { key: "test.owner" } },
											],
										},
									},
								],
								calendarSources: [
									{
										icon: "calendar",
										startAt: "startAt",
										slug: "bottle-dates",
										precision: "instant",
										name: { key: "test.bottle-dates" },
										subject: {
											entityAlias: "owned",
											schemas: [{ owner: { kind: "self" }, slug: EntitySchemaSlug.make("bottle") }],
										},
										query: {
											from: authoredEntity,
											output: {
												type: "rows",
												fields: [field("startAt", column(authoredEntity, "createdAt"))],
											},
										},
									},
								],
								integrationProviders: [
									{
										lot: "push",
										slug: "import",
										name: { key: "test.import" },
										settingsSchema: noteSettings,
										description: { key: "test.owned-integration" },
									},
									{
										page: [],
										url: "host",
										slug: "visits",
										lot: "browser",
										name: { key: "test.visits" },
										settingsSchema: noteSettings,
										scriptSlug: "whiskey.workflow",
										description: { key: "test.owned-integration" },
										observe: { kind: "activity", minimumSeconds: 0 },
									},
								],
							};
							const source = yield* normalizeInMemorySource(
								withCatalogs({
									manifest,
									compiledScripts: revisionCompiledScripts(manifest, "v1"),
								}),
							);
							const packageValue = normalizePluginPackage(source);
							const sourceId = yield* session.transaction(
								plugins
									.lockIngestion()
									.pipe(
										Effect.andThen(
											plugins.persist(packageValue, { scope: "user", ownerId: sourceUser }),
										),
									),
							);
							const entityId = EntityId.make(yield* randomUuid);
							yield* session.transaction(
								Effect.gen(function* () {
									const installation = yield* installations.restoreState({
										config: {},
										isHidden: true,
										userSettings: {},
										pluginId: sourceId,
										userId: sourceUser,
										createdAt: fixedDate,
										updatedAt: fixedDate,
										health: "installing",
										configuredSecretPaths: [],
										preserveExistingConfig: false,
										sortOrder: label === "A" ? 1 : 2,
										allowMissingRequiredSecrets: false,
										isInitialized: label !== "A" || mode !== "partial-quarantine",
									});
									assert(installation);
									yield* installations.activateRestored({
										id: installation.id,
										updatedAt: fixedDate,
										isHidden: label === "B",
										healthReason: label === "A" ? "Retained private claim" : null,
										health:
											mode !== "destination-conflict" && label === "A" ? "incompatible" : "ready",
										incompatibilityReason:
											mode !== "destination-conflict" && label === "A"
												? "package-identity-conflict"
												: null,
									});
									const provider = yield* plugins.resolveProviderBySlugs({
										pluginId: sourceId,
										providerSlug: "whiskey-provider",
									});
									assert(provider);
									yield* entities.insertMany([
										{
											name: label,
											id: entityId,
											scope: "user",
											externalId: label,
											userId: sourceUser,
											createdAt: fixedDate,
											updatedAt: fixedDate,
											providerId: provider.id,
											entitySchemaPluginId: sourceId,
											properties: { name: label, kind: "one" },
											entitySchemaSlug: EntitySchemaSlug.make("bottle"),
										},
									]);
									yield* relationships.insertMany([
										{
											scope: "user",
											properties: {},
											userId: sourceUser,
											createdAt: fixedDate,
											sourceEntityId: entityId,
											targetEntityId: entityId,
											relationshipSchemaPluginId: sourceId,
											id: RelationshipId.make(yield* randomUuid),
											relationshipSchemaSlug: RelationshipSchemaSlug.make("whiskey-link"),
										},
									]);
									yield* events.insertMany([
										{
											entityId,
											userId: sourceUser,
											createdAt: fixedDate,
											updatedAt: fixedDate,
											occurredAt: fixedDate,
											id: yield* randomUuid,
											sessionEntityId: entityId,
											eventSchemaSlug: "changed",
											properties: { value: label },
											eventSchemaPluginId: sourceId,
											orderKey: `logical-order-${label}`,
											orderCreatedAt:
												label === "A" ? logicalOrderCreatedAt.A : logicalOrderCreatedAt.B,
										},
									]);
									yield* automations.insertNotificationSubscription({
										metadata: null,
										isActive: false,
										userId: sourceUser,
										signalSchemaPluginId: sourceId,
										signalSchemaSlug: SignalSchemaSlug.make("whiskey.signal"),
									});
									if (label === "A") {
										yield* calendarSources.upsertOverride(
											{ userId: sourceUser, pluginId: sourceId, slug: "bottle-dates" },
											true,
										);
									}
									for (const suffix of ["", "-extra", "-unassociated"]) {
										const pluginInstallationId =
											suffix === "-unassociated" ? null : installation.id;
										const pluginLot = suffix === "-extra" ? "browser" : "push";
										yield* integrations.insertMany([
											{
												name: label,
												isDisabled: false,
												userId: sourceUser,
												pluginInstallationId,
												createdAt: fixedDate,
												updatedAt: fixedDate,
												minimumProgress: "0",
												lastFinishedAt: null,
												id: yield* randomUuid,
												maximumProgress: "100",
												sourceKey: yield* randomUuid,
												extraSettings: { disableOnContinuousErrors: false },
												lot: pluginInstallationId === null ? "sink" : pluginLot,
												excludedSites: suffix === "-extra" ? ["example.com"] : [],
												providerSpecifics: pluginInstallationId === null ? {} : { note: sourceId },
												webhookToken:
													pluginInstallationId === null
														? IntegrationWebhookToken.make(yield* randomUuid)
														: null,
												provider:
													pluginInstallationId === null
														? dataJsonSource
														: { push: "import", browser: "visits" }[pluginLot],
											},
										]);
									}
								}),
							);
							sources.push({ sourceId, entityId, packageValue });
						}
						const applications = yield* ApplicationsRepository.make;
						const removed = EntityId.make("removed-item");
						const [first] = sources;
						assert(first);
						const sharedDraft: PageDraft = {
							byline: true,
							accent: "default",
							title: "A selection",
							sections: [
								{ id: "words", kind: "text", body: "Kept" },
								itemSection("owned", first.entityId),
								itemSection("removed", removed),
							],
						};
						yield* session.run((db) =>
							db
								.insert(tables.sharedPage)
								.values({
									audience: "link",
									userId: sourceUser,
									draft: sharedDraft,
									id: "original-page",
								}),
						);
						yield* session.run((db) =>
							db
								.insert(tables.sharedEdition)
								.values({ draft: sharedDraft, id: "original-edition", pageId: "original-page" }),
						);
						const selected = sources[1];
						assert(selected);
						const originalInstallation = yield* installations.findByUserAndPlugin(
							sourceUser,
							selected.sourceId,
						);
						assert(originalInstallation);
						const placement = {
							id: yield* randomUuid,
							optionId: selected.entityId,
							action: {
								operationSlug: "record",
								installationId: originalInstallation.id,
								packageId: selected.packageValue.manifest.metadata.packageId,
							},
						};
						yield* applications.save({
							revision: 2,
							id: sourceUser,
							isDefault: true,
							author: "owner",
							home: [placement],
							userId: sourceUser,
							change: { kind: "shortcuts" },
							selection: [
								"p:" + originalInstallation.id,
								"v:" + originalInstallation.id + ":weather",
								"k:calendar",
							],
							pagePreferences: [
								{
									layout: "list",
									sort: "name-desc",
									key: "v:" + originalInstallation.id + ":weather",
								},
							],
						});
						yield* applications.save({
							home: [],
							revision: 1,
							author: "owner",
							id: "alternate",
							isDefault: false,
							userId: sourceUser,
							change: { kind: "created" },
							selection: ["p:" + originalInstallation.id],
							settings: { theme: "dark", readOnly: true, start: "session", name: "Workspace" },
						});
						const fs = yield* FileSystem.FileSystem;
						const directory = yield* fs.makeTempDirectoryScoped();
						const exportRunId = BackupRunId.make(yield* randomUuid);
						const staging = yield* BackupStaging;
						yield* session.run((db) =>
							db
								.insert(tables.backupRun)
								.values({ kind: "export", id: exportRunId, status: "running", userId: sourceUser }),
						);
						yield* Effect.addFinalizer(() =>
							Effect.ensuring(
								staging.cleanup(exportRunId).pipe(Effect.orDie),
								session
									.run((db) =>
										db.delete(tables.backupRun).where(eq(tables.backupRun.id, exportRunId)),
									)
									.pipe(Effect.asVoid, Effect.orDie),
							),
						);
						yield* staging.begin(exportRunId);
						const exported = yield* session.transaction(
							(yield* BackupExportSnapshot).prepareExportSnapshot(
								sourceUser,
								`${directory}/events.ndjson`,
								exportRunId,
							),
						);
						const exportedRecords = yield* collectExportFixtureRecords(exported, fs);
						const firstSource = sources[0];
						assert(firstSource);
						const firstKey = pluginPackageKey({
							scope: "user",
							packageId: firstSource.packageValue.manifest.metadata.packageId,
						});
						expect(exportedRecords.calendarSourceOverrides).toEqual([
							{ isHidden: true, pluginKey: firstKey, slug: "bottle-dates" },
						]);
						const exportedEventSection = exported.sections.find(
							({ path }) => path === "events.ndjson",
						);
						assert(exportedEventSection);
						const originalEventLines = (yield* fs.readFileString(exportedEventSection.filePath))
							.trim()
							.split("\n");
						const originalEvents: ArchiveEvent[] = [];
						for (const line of originalEventLines) {
							originalEvents.push(
								yield* Schema.decodeEffect(Schema.fromJsonString(ArchiveEvent))(line),
							);
						}
						const validated = yield* validateArchiveStream(
							createArchiveStream({
								assets: [],
								appVersion: "test",
								records: exported.records,
								archiveId: "private-round-trip",
								redactions: exported.redactions,
								createdAt: "2026-10-01T00:00:00.000Z",
								requiredPlugins: exported.requiredPlugins,
								sections: exported.sections.map(({ filePath, ...section }) => ({
									...section,
									chunks: Stream.toAsyncIterable(fs.stream(filePath)),
								})),
							}),
							{ directory },
						);
						const validatedRecords = yield* collectFixtureRecords(validated);
						let systemId: null | string = null;
						if (mode === "destination-conflict") {
							systemId = yield* session.transaction(
								plugins
									.lockIngestion()
									.pipe(
										Effect.andThen(
											plugins.persist(first.packageValue, { ownerId: null, scope: "system" }),
										),
									),
							);
						}
						const systemBefore =
							systemId === null ? null : yield* plugins.findActiveSystemPluginById(systemId);
						const pluginRestore = yield* PluginBackupRestore;
						const prepared = yield* pluginRestore.prepare(validated.records.privatePlugins);
						const { ids, definitions: restoredDefinitions } = yield* session.transaction(
							Effect.gen(function* () {
								const persistedIds = yield* pluginRestore.persist(destinationUser, prepared);
								const definitions = yield* pluginRestore.buildDefinitions(prepared, persistedIds);
								yield* preflightFixtureRecords(
									destinationUser,
									validatedRecords,
									validated.sections["events.ndjson"],
									persistedIds,
									definitions,
									[],
								);
								return { definitions, ids: persistedIds };
							}),
						);
						yield* restoreFixtureRecords(
							destinationUser,
							validatedRecords,
							new Map(),
							validated.sections["events.ndjson"],
							ids,
							restoredDefinitions,
							validated.sections["shared-pages.ndjson"],
						);
						const [copy] = yield* session.run((db) =>
							db
								.select()
								.from(tables.sharedPage)
								.where(eq(tables.sharedPage.userId, destinationUser)),
						);
						assert(copy);
						expect(copy.id).not.toBe("original-page");
						expect(copy.audience).toBe("private");
						const [, ownedItem, removedItem] = copy.draft.sections;
						assert(ownedItem?.kind === "item" && removedItem?.kind === "item");
						expect(ownedItem.entityId).not.toBe(first.entityId);
						expect(removedItem.entityId).toBe(removed);
						const editions = yield* session.run((db) =>
							db
								.select()
								.from(tables.sharedEdition)
								.where(eq(tables.sharedEdition.pageId, copy.id)),
						);
						expect(editions).toEqual([]);
						const restoredApps = yield* applications.listApps(destinationUser);
						const extra = restoredApps.find((app) => !app.isDefault);
						assert(extra);
						expect(extra.settings?.name).toBe("Workspace");
						expect(extra.settings?.readOnly).toBe(true);
						expect(extra.id).not.toBe("alternate");
						const restoredHome = yield* applications.defaultFor(destinationUser);
						assert(restoredHome);
						const shortcut = restoredHome.home[0];
						assert(shortcut);
						expect(shortcut.id).not.toBe(placement.id);
						expect(shortcut.optionId).not.toBe(placement.optionId);
						const restoredCopy = yield* applications.defaultFor(destinationUser, extra.id);
						expect(restoredCopy?.selection).toEqual(restoredHome.selection?.slice(0, 1) ?? []);
						for (const [index, source] of sources.entries()) {
							const key = pluginPackageKey({
								scope: "user",
								packageId: source.packageValue.manifest.metadata.packageId,
							});
							const targetId = ids.get(key);
							assert(targetId);
							expect(targetId).not.toBe(source.sourceId);
							const installation = yield* installations.findByUserAndPlugin(
								destinationUser,
								targetId,
							);
							if (index === 1) {
								assert(installation);
								expect(shortcut.action.installationId).toBe(installation.id);
								expect(restoredHome.selection).toEqual([
									"p:" + installation.id,
									"v:" + installation.id + ":weather",
									"k:calendar",
								]);
								expect(restoredHome.pagePreferences).toEqual([
									{ layout: "list", sort: "name-desc", key: "v:" + installation.id + ":weather" },
								]);
								const [restoredOption] = yield* session.run((db) =>
									db
										.select({ id: tables.entity.id })
										.from(tables.entity)
										.where(eq(tables.entity.id, shortcut.optionId)),
								);
								expect(restoredOption?.id).toBe(shortcut.optionId);
							}
							expect(installation).toMatchObject({
								isHidden: index === 1,
								health: index === 0 ? "incompatible" : "ready",
								isInitialized: index !== 0 || mode !== "partial-quarantine",
								incompatibilityReason: index === 0 ? "package-identity-conflict" : null,
							});
						}
						const restoredCalendarOverrides = yield* session.run((db) =>
							db
								.select({
									slug: tables.calendarSourceOverride.slug,
									isHidden: tables.calendarSourceOverride.isHidden,
									pluginId: tables.calendarSourceOverride.pluginId,
								})
								.from(tables.calendarSourceOverride)
								.where(eq(tables.calendarSourceOverride.userId, destinationUser)),
						);
						expect(restoredCalendarOverrides).toEqual<unknown>([
							{ isHidden: true, slug: "bottle-dates", pluginId: ids.get(firstKey) },
						]);
						const restoredEntities = yield* (yield* EntitiesRepository).listUserEntitiesForBackup(
							destinationUser,
						);
						expect(restoredEntities).toHaveLength(2);
						for (const row of restoredEntities) {
							expect([...ids.values()]).toContain<unknown>(row.entitySchemaPluginId);
							expect(row.provider?.pluginId).toBe<unknown>(row.entitySchemaPluginId);
						}
						const reexportRunId = BackupRunId.make(yield* randomUuid);
						yield* session.run((db) =>
							db
								.insert(tables.backupRun)
								.values({
									kind: "export",
									id: reexportRunId,
									status: "running",
									userId: destinationUser,
								}),
						);
						yield* Effect.addFinalizer(() =>
							Effect.ensuring(
								staging.cleanup(reexportRunId).pipe(Effect.orDie),
								session
									.run((db) =>
										db.delete(tables.backupRun).where(eq(tables.backupRun.id, reexportRunId)),
									)
									.pipe(Effect.asVoid, Effect.orDie),
							),
						);
						yield* staging.begin(reexportRunId);
						const reexported = yield* session.transaction(
							(yield* BackupExportSnapshot).prepareExportSnapshot(
								destinationUser,
								`${directory}/restored-events.ndjson`,
								reexportRunId,
							),
						);
						const reexportedRecords = yield* collectExportFixtureRecords(reexported, fs);
						expect(reexported.records.privatePlugins).toHaveLength(2);
						expect(manifestsByKey(exported.records.privatePlugins)).toEqual(
							Object.fromEntries(
								sources.map(({ packageValue }) => [
									pluginPackageKey({
										scope: "user",
										packageId: packageValue.manifest.metadata.packageId,
									}),
									stableStringify(packageValue.manifest),
								]),
							),
						);
						expect(manifestsByKey(reexported.records.privatePlugins)).toEqual(
							manifestsByKey(exported.records.privatePlugins),
						);
						for (const source of sources) {
							const targetId = ids.get(
								pluginPackageKey({
									scope: "user",
									packageId: source.packageValue.manifest.metadata.packageId,
								}),
							);
							const definition =
								restoredDefinitions.savedViews[
									definitionKey("saved-view", definitionOwner(targetId ?? null), "all-bottles")
								];
							expect(definition?.dataSources?.queries["records"]?.output).toMatchObject({
								fields: [{}, { expr: { reference: { kind: "local", pluginId: targetId } } }],
							});
						}
						expect(reexportedRecords.integrations).toHaveLength(6);
						for (const integration of reexportedRecords.integrations) {
							if (integration.packageKey === null) {
								expect(integration.provider).toBe(dataJsonSource);
								expect(integration.providerSpecifics).toEqual({});
								continue;
							}
							const source = sources[integration.name === "A" ? 0 : 1];
							assert(source);
							expect(integration.providerSpecifics).toEqual({ note: source.sourceId });
							expect(integration.excludedSites).toEqual(
								integration.lot === "browser" ? ["example.com"] : [],
							);
							expect(integration.packageKey).toBe(
								pluginPackageKey({
									scope: "user",
									packageId: source.packageValue.manifest.metadata.packageId,
								}),
							);
						}
						expect(reexportedRecords.notificationSubscriptions).toHaveLength(2);
						expect(
							new Set(
								reexportedRecords.notificationSubscriptions.map(
									({ signalSchemaPluginKey }) => signalSchemaPluginKey,
								),
							).size,
						).toBe(2);
						expect(reexportedRecords.relationships).toHaveLength(2);
						for (const relationship of reexportedRecords.relationships) {
							const entity = reexportedRecords.entities.find(
								({ id }) => id === relationship.sourceEntityId,
							);
							expect(entity?.entitySchemaPluginKey).toBe(relationship.relationshipSchemaPluginKey);
							expect(relationship.targetEntityId).toBe(relationship.sourceEntityId);
						}
						const reexportedEventSection = reexported.sections.find(
							({ path }) => path === "events.ndjson",
						);
						assert(reexportedEventSection);
						const eventLines = (yield* fs.readFileString(reexportedEventSection.filePath))
							.trim()
							.split("\n");
						expect(eventLines).toHaveLength(2);
						const restoredEvents: ArchiveEvent[] = [];
						for (const line of eventLines) {
							const event = yield* Schema.decodeEffect(Schema.fromJsonString(ArchiveEvent))(line);
							restoredEvents.push(event);
							const entity = reexportedRecords.entities.find(({ id }) => id === event.entityId);
							expect(entity?.entitySchemaPluginKey).toBe(event.eventSchemaPluginKey);
							expect(event.sessionEntityId).toBe(event.entityId);
						}
						expect(new Set(restoredEvents.map(({ orderKey }) => orderKey))).toEqual(
							new Set(["logical-order-A", "logical-order-B"]),
						);
						for (const event of restoredEvents) {
							const original = originalEvents.find(({ orderKey }) => orderKey === event.orderKey);
							assert(original);
							expect(event.orderCreatedAt).toBe(original.orderCreatedAt);
							expect(event.id).not.toBe(original.id);
						}
						expect(
							reexported.records.installations.find(
								({ lifecycleIntent }) => lifecycleIntent === "incompatible",
							),
						).toMatchObject({
							hiddenIntent: false,
							isInitialized: mode !== "partial-quarantine",
							incompatibilityReason: "package-identity-conflict",
						});
						if (systemId !== null) {
							expect(yield* plugins.findActiveSystemPluginById(systemId)).toEqual(systemBefore);
						}
					}).pipe(Effect.scoped),
				testTimeout,
			);
		});
	}
});
