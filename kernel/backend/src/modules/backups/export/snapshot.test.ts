import { expect } from "bun:test";
import { tmpdir } from "node:os";

import { BunFileSystem } from "@effect/platform-bun";
import type { PluginCalendarSource } from "@ryot-io/contract/modules/plugins/manifest";
import { pluginPackageKey } from "@ryot-io/contract/modules/plugins/references";
import type { AuthoredResultsTableSavedViewSettings } from "@ryot-io/contract/modules/saved-views/schemas";
import {
	BackupRunId,
	EntitySchemaSlug,
	NotificationSubscriptionId,
	PluginPackageId,
	SignalSchemaSlug,
	UserId,
} from "@ryot-io/contract/schema/brands";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { defaultUserPreferences } from "@ryot-io/contract/schema/user-preferences";
import { fixtureManifest, manifestCatalogs, testPluginPackageId } from "@ryot-io/contract/testing";
import { buildDefinitionSnapshot } from "@ryot-io/definitions/snapshot";
import { mergeManifestDefinitions } from "@ryot-io/definitions/source";
import { clientArtifactMetadata, clientDeclarationHash } from "@ryot-io/plugin-client-contract";
import { column, document, field, rows, table } from "@ryot-io/ryotql";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { objectContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it, layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, FileSystem, Layer, Ref } from "effect";

import { collectManagedAssetLocators } from "#lib/domain/managed-asset-locators";
import { AuthRepository } from "#modules/accounts/auth/repository";
import { ApplicationsRepository } from "#modules/applications/repository";
import { ManagedAssetsService } from "#modules/assets/storage/managed-assets";
import { AutomationsRepository } from "#modules/automations/repository";
import { BackupStaging } from "#modules/backups/staging";
import { DefinitionRepository } from "#modules/definitions/repository";
import { EntitiesRepository } from "#modules/entities/repository";
import { EventsRepository } from "#modules/events/repository";
import { IntegrationsRepository } from "#modules/integrations/repository";
import { PluginInstallationRepository } from "#modules/plugins/installations/repository";
import { pluginContentHash } from "#modules/plugins/packages/pipeline";
import {
	PluginRepository,
	type UnreadablePrivatePlugin,
} from "#modules/plugins/packages/repository";
import { PluginRevisionIncompatibleError } from "#modules/plugins/packages/validation";
import { fixtureClientArtifact, fixturePluginSource } from "#modules/plugins/source.test-support";
import { RelationshipsRepository } from "#modules/relationships/repository";

import { collectExportFixtureRecords } from "../archive/archive.test-support";
import { archiveError } from "../archive/error";
import { ARCHIVE_CODECS } from "../archive/schemas";
import { decodeNdjson, IncrementalSha256 } from "../archive/streaming";
import { BackupExportRepository } from "./repository";
import {
	BackupExportSnapshot,
	BackupPluginUnreadable,
	requireNotificationMetadataSchema,
	requirePluginKey,
} from "./snapshot";

it("does not archive managed assets stored in schema-declared secret fields", () => {
	const propertiesSchema: PropertySchema = {
		fields: {
			publicAsset: {
				type: "object",
				properties: {},
				label: "Public asset",
				description: "Public asset",
				validation: { asset: true },
			},
			secretAsset: {
				secret: true,
				type: "object",
				properties: {},
				label: "Secret asset",
				validation: { asset: true },
				description: "Secret asset",
			},
		},
	};
	expect(
		collectManagedAssetLocators([
			{
				propertiesSchema,
				properties: {
					publicAsset: { type: "local", key: "permanent/public.bin" },
					secretAsset: { type: "local", key: "permanent/secret.bin" },
				},
			},
		]),
	).toEqual([{ type: "local", key: "permanent/public.bin" }]);
});

it("collects nested managed assets once per locator", () => {
	const asset = {
		type: "object",
		properties: {},
		label: "Asset",
		description: "Asset",
		validation: { asset: true },
	} as const;
	const propertiesSchema: PropertySchema = {
		fields: {
			cover: asset,
			gallery: {
				type: "array",
				label: "Gallery",
				description: "Gallery",
				items: {
					type: "object",
					label: "Gallery item",
					description: "Gallery item",
					properties: { image: asset },
				},
			},
		},
	};
	expect(
		collectManagedAssetLocators([
			{
				propertiesSchema,
				properties: {
					cover: { type: "local", key: "permanent/one.bin" },
					gallery: [
						{ image: { type: "s3", key: "permanent/two.png" } },
						{ image: { type: "local", key: "permanent/one.bin" } },
					],
				},
			},
		]),
	).toEqual([
		{ type: "local", key: "permanent/one.bin" },
		{ type: "s3", key: "permanent/two.png" },
	]);
});

it.effect(
	"rejects non-null notification metadata without its signal schema",
	() =>
		Effect.gen(function* () {
			const error = yield* requireNotificationMetadataSchema(
				{
					isActive: false,
					signalSchemaPluginKey: null,
					metadata: { token: "secret" },
					signalSchemaSlug: "missing.signal",
				},
				undefined,
			).pipe(Effect.flip);
			expect(error.message).toContain("unavailable signal schema 'missing.signal'");
			expect(
				yield* requireNotificationMetadataSchema(
					{
						metadata: null,
						isActive: false,
						signalSchemaPluginKey: null,
						signalSchemaSlug: "missing.signal",
					},
					undefined,
				),
			).toBeUndefined();
		}),
	testTimeout,
);

it.effect(
	"resolves archive keys from persisted plugin IDs",
	() =>
		Effect.gen(function* () {
			const persistedKey = pluginPackageKey({
				scope: "user",
				packageId: fixtureManifest().metadata.packageId,
			});
			const currentKey = pluginPackageKey({ scope: "user", packageId: testPluginPackageId() });
			const keys = new Map([
				["current-plugin", currentKey],
				["persisted-plugin", persistedKey],
			]);
			expect(yield* requirePluginKey(keys, "persisted-plugin")).toBe(persistedKey);
			assertExitFails(
				yield* Effect.exit(requirePluginKey(keys, "unavailable-plugin")),
				archiveError("invalid_entry", "Backup references unavailable plugin 'unavailable-plugin'"),
			);
		}),
	testTimeout,
);

const userId = UserId.make("user-1");

const installationRow = (input: {
	readonly id: string;
	readonly pluginId: string;
	readonly packageId: PluginPackageId;
	readonly pluginScope: "user" | "system";
}) => ({
	...input,
	userId,
	config: {},
	sortOrder: 0,
	isHidden: false,
	userSettings: {},
	healthReason: null,
	isInitialized: true,
	uninstalledAt: null,
	health: "ready" as const,
	incompatibilityReason: null,
	activeConfigRevisionId: null,
	createdAt: new Date("2026-08-24T12:00:00.000Z"),
	updatedAt: new Date("2026-08-24T12:00:00.000Z"),
});

class FakeExportReads extends Context.Service<
	FakeExportReads,
	{ readonly privateReads: Effect.Effect<number>; readonly portableReads: Effect.Effect<number> }
>()("@ryot-io/kernel-backend/modules/backups/export/snapshot.test/FakeExportReads") {}

const makeExportReads = Effect.gen(function* () {
	const privateReads = yield* Ref.make(0);
	const portableReads = yield* Ref.make(0);
	return {
		privateReads,
		portableReads,
		service: FakeExportReads.of({
			privateReads: Ref.get(privateReads),
			portableReads: Ref.get(portableReads),
		}),
	};
});

const withExportReads = <A, E, R>(
	build: (reads: Effect.Success<typeof makeExportReads>) => Layer.Layer<A, E, R>,
) =>
	Layer.unwrap(
		makeExportReads.pipe(
			Effect.map((reads) =>
				Layer.merge(build(reads), Layer.succeed(FakeExportReads, reads.service)),
			),
		),
	);

const privateRecordsEventsPath = `${tmpdir()}/backup-export-installations-${crypto.randomUUID()}.ndjson`;
const privateRecordsRunId = BackupRunId.make("backup-export-private-records-test");
const systemPackageId = PluginPackageId.make("test/system");
const defaultPackageId = PluginPackageId.make("test/default");
const systemInstallation = installationRow({
	pluginScope: "system",
	id: "installation-system",
	packageId: systemPackageId,
	pluginId: "system-plugin-id",
});
const configuredSystemInstallation = {
	...systemInstallation,
	config: { locale: "source-only", token: "source-system-secret" },
};
const unavailableSystemInstallation = installationRow({
	pluginScope: "system",
	id: "installation-unavailable",
	pluginId: "unavailable-plugin-id",
	packageId: PluginPackageId.make("test/unavailable"),
});
const defaultSystemInstallation = installationRow({
	pluginScope: "system",
	id: "installation-default",
	packageId: defaultPackageId,
	pluginId: "default-plugin-id",
});
const privateInstallation = {
	...installationRow({
		pluginScope: "user",
		id: "installation-private",
		pluginId: "private-plugin-id",
		packageId: fixtureManifest().metadata.packageId,
	}),
	health: "incompatible" as const,
	activeConfigRevisionId: "source-config-revision",
	incompatibilityReason: "package-identity-conflict" as const,
	config: { token: "secret", unit: "minutes", region: "local", accountToken: "account-secret" },
};
const retainedCalendarSource: PluginCalendarSource = {
	icon: "calendar",
	startAt: "startAt",
	precision: "instant",
	slug: "retained-dates",
	name: { key: "test.retained-dates" },
	subject: {
		entityAlias: "retained",
		schemas: [{ owner: { kind: "self" }, slug: EntitySchemaSlug.make("private-record") }],
	},
	query: {
		from: table("entity", "retained"),
		output: {
			type: "rows",
			fields: [field("startAt", column(table("entity", "retained"), "createdAt"))],
		},
	},
};

const privateManifest = {
	...fixtureManifest(),
	crons: [],
	hooks: [],
	scripts: [],
	workflows: [],
	providers: [],
	operations: [],
	signalSchemas: [],
	userBootstrap: [],
	relationshipSchemas: [],
	metadata: fixtureManifest().metadata,
	calendarSources: [retainedCalendarSource],
	client: {
		homeView: null,
		exports: {
			card: {
				entry: "client/card.tsx",
				kind: "component" as const,
				automaticEntityPresentations: false,
			},
		},
	},
	savedViews: [
		{
			icon: "box",
			sortOrder: 0,
			slug: "retained-view",
			name: { key: "test.retained-view" },
			renderer: { kind: "kernel" as const, name: "results-table" as const },
			dataSources: document({
				records: rows(table("entity", "retained"), {
					fields: [field("id", column(table("entity", "retained"), "id"))],
				}),
			}),
			settings: {
				pageSize: 50,
				entityLink: null,
				rowKeyFields: ["id"],
				sourceName: "records",
				columns: [{ field: "id", displayKind: "text", label: { key: "test.id" } }],
			} satisfies AuthoredResultsTableSavedViewSettings,
		},
	],
	entitySchemas: [
		{
			icon: "box",
			eventSchemas: [],
			slug: "private-record",
			name: { key: "test.private-record" },
			propertiesSchema: {
				fields: {
					title: { description: "Title", type: "string" as const, label: { key: "test.title" } },
					token: {
						description: "Token",
						secret: true as const,
						type: "string" as const,
						label: { key: "test.token" },
					},
					relatedEntityId: {
						type: "string" as const,
						description: "Related entity",
						label: { key: "test.related-entity" },
						reference: { kind: "entity-id" as const },
					},
				},
			},
		},
	],
	configSchema: {
		unknownKeys: "strict" as const,
		fields: {
			region: { description: "Region", type: "string" as const, label: { key: "test.region" } },
			unit: {
				validation: {},
				description: "Unit",
				type: "string" as const,
				label: { key: "test.unit" },
			},
			token: {
				description: "Token",
				secret: true as const,
				type: "string" as const,
				label: { key: "test.token" },
				validation: { required: true as const },
			},
			accountToken: {
				secret: true as const,
				type: "string" as const,
				description: "Account token",
				label: { key: "test.account-token" },
				validation: { required: true as const },
			},
		},
	},
	integrationProviders: [
		{
			lot: "push" as const,
			slug: "private-push",
			name: { key: "test.private-push" },
			description: { key: "test.private-push-integration" },
			settingsSchema: {
				unknownKeys: "strict" as const,
				fields: {
					endpoint: {
						validation: {},
						description: "Endpoint",
						type: "string" as const,
						label: { key: "test.endpoint" },
					},
					credentials: {
						type: "object" as const,
						description: "Credentials",
						label: { key: "test.credentials" },
						properties: {
							token: {
								description: "Token",
								secret: true as const,
								type: "string" as const,
								label: { key: "test.token" },
								validation: { required: true as const },
							},
						},
					},
				},
			},
		},
	],
};
const privateCompiledFiles = [
	...fixtureClientArtifact(privateManifest.metadata.packageId, privateManifest.client).files,
	{
		name: "asset.png",
		staticImports: [],
		contentType: "image/png",
		contents: new Uint8Array([0x00, 0xff, 0x80, 0x41]),
	},
];
const privateCompiledClient = {
	...clientArtifactMetadata(privateManifest.metadata.packageId, privateCompiledFiles, {
		imports: [],
		clientDeclarationHash: clientDeclarationHash(privateManifest.client),
	}),
	files: privateCompiledFiles,
};
const privateSourceHash = pluginContentHash(
	fixturePluginSource.hash,
	privateManifest,
	manifestCatalogs(privateManifest),
	[],
	privateCompiledClient,
);
const differentOwnerManifest = {
	...privateManifest,
	entitySchemas: privateManifest.entitySchemas.map((definition) => ({
		...definition,
		propertiesSchema: {
			fields: {
				title: { description: "Title", type: "string" as const, label: { key: "test.title" } },
			},
		},
	})),
};
const effectiveDefinitions = buildDefinitionSnapshot(
	mergeManifestDefinitions(
		{
			savedViews: [],
			entitySchemas: [],
			calendarSources: [],
			relationshipSchemas: [],
			signalSchemas: [
				{
					pluginId: null,
					slug: "default.signal",
					catalogState: "active",
					propertiesSchema: { fields: {} },
					audiencePolicy: { kind: "actor" },
					name: { key: "test.default-signal" },
					notificationHookSlug: "automation.notification",
				},
				{
					pluginId: null,
					slug: "changed.signal",
					catalogState: "active",
					propertiesSchema: { fields: {} },
					audiencePolicy: { kind: "actor" },
					name: { key: "test.changed-signal" },
					notificationHookSlug: "automation.notification",
				},
			],
		},
		[{ id: "different-plugin-id", manifest: differentOwnerManifest }],
	),
);
const privateTimestamp = new Date("2026-08-24T12:00:00.000Z");
const privateKey = pluginPackageKey({
	scope: "user",
	packageId: privateManifest.metadata.packageId,
});
const systemKey = pluginPackageKey({ scope: "system", packageId: systemPackageId });
const storedSystemPlugin = (id: string, packageId: PluginPackageId, contentHash: string) => ({
	id,
	packageId,
	contentHash,
	scripts: [],
	ownerId: null,
	status: "active",
	scope: "system" as const,
	activationId: `${id}-activation`,
	manifest: {
		...fixtureManifest(packageId),
		metadata: { ...fixtureManifest(packageId).metadata, version: "1.0.0" },
	},
});

const exportRepositoryDefaults = {
	addDependencyIds: () => Effect.void,
	sharedPages: () => Effect.succeed([]),
	assertMetadataBounds: () => Effect.void,
	listReminders: () => Effect.succeed([]),
	discoverDependencies: () => Effect.void,
	listFoldValues: () => Effect.succeed([]),
	discoverSnapshotDependencies: () => Effect.succeed(0),
};
const exportDefaults = Layer.mergeAll(
	Layer.mock(ApplicationsRepository, { defaultFor: () => Effect.succeed(null) }),
	Layer.mock(BackupStaging, { listRecords: () => Effect.succeed([]) }),
	BunFileSystem.layer,
	Layer.mock(AuthRepository, {
		getPortableProfile: () =>
			Effect.succeed({
				image: null,
				name: "Owner",
				pluginPublisher: null,
				preferences: { ...defaultUserPreferences },
			}),
	}),
	Layer.mock(RelationshipsRepository, { listUserRelationshipsForBackup: () => Effect.succeed([]) }),
);

const privateRecordsExportLayer = (unreadable: ReadonlyArray<UnreadablePrivatePlugin> = []) =>
	Layer.effect(BackupExportSnapshot, BackupExportSnapshot.make).pipe(
		Layer.provideMerge(exportDefaults),
		Layer.provideMerge(
			Layer.mergeAll(
				Layer.mock(BackupExportRepository, {
					...exportRepositoryDefaults,
					listReferencedInstallationIds: () => Effect.succeed(["installation-private"]),
					listCalendarSourceOverrides: (_userId, page) =>
						Effect.succeed(
							page?.after === undefined
								? [
										{
											userId,
											isHidden: true,
											slug: "retained-dates",
											pluginId: "private-plugin-id",
										},
										{
											userId,
											isHidden: true,
											slug: "removed-dates",
											pluginId: "private-plugin-id",
										},
										{
											userId,
											isHidden: true,
											slug: "retained-dates",
											pluginId: "removed-plugin-id",
										},
									]
								: [],
						),
				}),
				Layer.mock(DefinitionRepository, {
					getUserSnapshot: (_userId, options) =>
						Effect.sync(() => {
							expect(options.listed).toBe(true);
							return effectiveDefinitions;
						}),
				}),
				Layer.mock(EventsRepository, { listUserEventsForBackup: () => Effect.succeed([]) }),
				Layer.mock(IntegrationsRepository, {
					listForBackup: (_userId, page) =>
						Effect.succeed(
							page?.afterId === undefined
								? [
										{
											userId,
											isDisabled: false,
											excludedSites: [],
											id: "integration-1",
											name: "Private push",
											lot: "push" as const,
											minimumProgress: "2",
											lastFinishedAt: null,
											maximumProgress: "95",
											provider: "private-push",
											sourceKey: "integration-source",
											pluginInstallationId: "installation-private",
											createdAt: new Date("2026-08-24T12:00:00.000Z"),
											updatedAt: new Date("2026-08-24T12:00:00.000Z"),
											extraSettings: { disableOnContinuousErrors: true },
											providerSpecifics: {
												endpoint: "local",
												credentials: { token: "integration-secret" },
											},
										},
									]
								: [],
						),
				}),
				Layer.mock(EntitiesRepository, {
					listGlobalEntitiesByIdsForBackup: () => Effect.succeed([]),
					listUserEntitiesForBackup: (_userId, page) =>
						Effect.succeed(
							page?.afterId === undefined
								? [
										{
											provider: null,
											externalId: null,
											populatedAt: null,
											id: "private-entity",
											name: "Private entity",
											entitySchemaSlug: "private-record",
											entitySchemaPluginId: "private-plugin-id",
											createdAt: new Date("2026-08-24T12:00:00.000Z"),
											updatedAt: new Date("2026-08-24T12:00:00.000Z"),
											properties: {
												token: "entity-secret",
												title: "Private title",
												relatedEntityId: "private-entity",
											},
										},
									]
								: [],
						),
				}),
				Layer.mock(AutomationsRepository, {
					listNotificationSubscriptionsForBackup: (_userId, page) =>
						Effect.succeed(
							page?.afterId === undefined
								? [
										{
											userId,
											metadata: null,
											isActive: true,
											signalSchemaPluginId: null,
											createdAt: privateTimestamp.toISOString(),
											updatedAt: privateTimestamp.toISOString(),
											id: NotificationSubscriptionId.make("default-rule"),
											signalSchemaSlug: SignalSchemaSlug.make("default.signal"),
										},
										{
											userId,
											metadata: null,
											isActive: false,
											signalSchemaPluginId: null,
											createdAt: privateTimestamp.toISOString(),
											updatedAt: privateTimestamp.toISOString(),
											id: NotificationSubscriptionId.make("changed-rule"),
											signalSchemaSlug: SignalSchemaSlug.make("changed.signal"),
										},
									]
								: [],
						),
				}),
				Layer.mock(ManagedAssetsService, { verifyManagedAssetOwnership: () => Effect.succeed([]) }),
				Layer.mock(PluginRepository, {
					listUnreadablePrivateForUser: () => Effect.succeed([...unreadable]),
					listActiveSystemPlugins: () =>
						Effect.succeed([
							storedSystemPlugin("default-plugin-id", defaultPackageId, "b".repeat(64)),
							storedSystemPlugin("system-plugin-id", systemPackageId, "a".repeat(64)),
						]),
					listCompiledPackageArtifacts: () =>
						Effect.succeed({
							compiledScripts: [],
							source: fixturePluginSource,
							recordedManifest: privateManifest,
							compiledClient: privateCompiledClient,
							catalogs: manifestCatalogs(privateManifest),
						}),
					listPrivateForUser: () =>
						Effect.succeed([
							{
								scripts: [],
								ownerId: userId,
								scope: "user" as const,
								id: "private-plugin-id",
								status: "active" as const,
								manifest: privateManifest,
								contentHash: privateSourceHash,
								activationId: "private-activation",
								packageId: privateManifest.metadata.packageId,
							},
						]),
				}),
				Layer.mock(PluginInstallationRepository, {
					listHydratedForUser: () =>
						Effect.succeed([
							configuredSystemInstallation,
							defaultSystemInstallation,
							unavailableSystemInstallation,
							privateInstallation,
						]),
				}),
			),
		),
	);

layer(privateRecordsExportLayer())((test) => {
	test.effect(
		"exports private records from their persisted package when effective ownership differs",
		() =>
			Effect.gen(function* () {
				const snapshot = yield* BackupExportSnapshot;
				const prepared = yield* snapshot.prepareExportSnapshot(
					userId,
					privateRecordsEventsPath,
					privateRecordsRunId,
				);
				const fs = yield* FileSystem.FileSystem;
				const records = yield* collectExportFixtureRecords(prepared, fs);
				expect(prepared.records.installations.map(({ packageKey }) => packageKey)).toEqual([
					systemKey,
					privateKey,
				]);
				expect(prepared.records.privatePlugins).toEqual<unknown>([
					objectContaining({
						key: privateKey,
						contentHash: privateSourceHash,
						source: fixturePluginSource.files,
						compiledClient: privateCompiledClient,
						packageId: privateManifest.metadata.packageId,
					}),
				]);
				expect(records.calendarSourceOverrides).toEqual([
					{ isHidden: true, pluginKey: privateKey, slug: "retained-dates" },
				]);
				expect(records.entities).toEqual<unknown>([
					objectContaining({
						id: "private-entity",
						entitySchemaPluginKey: privateKey,
						properties: { title: "Private title", relatedEntityId: "private-entity" },
					}),
				]);
				expect(prepared.redactions).toContain("/entities/private-entity/properties/token");
				expect(prepared.records.installations[0]).toMatchObject({
					config: {},
					configuredSecretPaths: [],
				});
				expect(prepared.records.installations[1]?.config).toEqual({
					unit: "minutes",
					region: "local",
				});
				expect(prepared.records.installations[1]?.configuredSecretPaths).toEqual([
					"/token",
					"/accountToken",
				]);
				expect(prepared.redactions).toContain(
					'/installations/["user","test~1fixture"]/config/token',
				);
				expect(prepared.records.installations[1]).not.toHaveProperty("id");
				expect(prepared.records.installations[1]).not.toHaveProperty("activeConfigRevisionId");
				expect(prepared.records.installations[1]).toMatchObject({
					hiddenIntent: false,
					isInitialized: true,
					lifecycleIntent: "incompatible",
					incompatibilityReason: "package-identity-conflict",
				});
				expect(records.notificationSubscriptions).toEqual([
					{
						metadata: null,
						isActive: false,
						signalSchemaPluginKey: null,
						signalSchemaSlug: "changed.signal",
					},
				]);
				expect(records.integrations).toEqual<unknown>([
					objectContaining({
						packageKey: privateKey,
						configuredSecretPaths: ["/credentials/token"],
						providerSpecifics: { credentials: {}, endpoint: "local" },
					}),
				]);
				expect(prepared.requiredPlugins).toMatchObject([
					{ version: "1.0.0", packageId: systemPackageId, contentHash: "a".repeat(64) },
				]);
			}),
		testTimeout,
	);
});

const unreadablePackageId = PluginPackageId.make("test/unreadable");
layer(
	privateRecordsExportLayer([
		{
			scope: "user",
			ownerId: userId,
			status: "active",
			contentHash: "unreadable",
			id: "unreadable-plugin-id",
			packageId: unreadablePackageId,
			activationId: "unreadable-activation",
			unreadable: new PluginRevisionIncompatibleError({
				pluginId: "unreadable-plugin-id",
				requirement: { code: "rebuild-required" },
			}),
		},
	]),
)((test) => {
	test.effect(
		"refuses to export while a private plugin can't be read instead of leaving it out",
		() =>
			Effect.gen(function* () {
				const snapshot = yield* BackupExportSnapshot;
				assertExitFails(
					yield* Effect.exit(
						snapshot.prepareExportSnapshot(userId, privateRecordsEventsPath, privateRecordsRunId),
					),
					new BackupPluginUnreadable({ packageId: unreadablePackageId }),
				);
			}),
		testTimeout,
	);
});

const eventPagesPath = `${tmpdir()}/backup-export-events-${crypto.randomUUID()}.ndjson`;
const eventPagesRunId = BackupRunId.make("backup-export-event-pages-test");
const eventPagesTimestamp = new Date("2026-08-24T12:00:00.000Z");
const eventPagesManifest = {
	...fixtureManifest(),
	crons: [],
	hooks: [],
	scripts: [],
	workflows: [],
	providers: [],
	operations: [],
	savedViews: [],
	signalSchemas: [],
	userBootstrap: [],
	relationshipSchemas: [],
	integrationProviders: [],
	metadata: fixtureManifest().metadata,
	configSchema: { fields: {}, unknownKeys: "strict" as const },
	entitySchemas: [
		{
			icon: "box",
			slug: "private-record",
			propertiesSchema: { fields: {} },
			name: { key: "test.private-record" },
			eventSchemas: [
				{
					slug: "logged",
					name: { key: "test.logged" },
					propertiesSchema: {
						fields: {
							note: { description: "Note", type: "string" as const, label: { key: "test.note" } },
							token: {
								description: "Token",
								secret: true as const,
								type: "string" as const,
								label: { key: "test.token" },
							},
							image: {
								properties: {},
								description: "Image",
								type: "object" as const,
								label: { key: "test.image" },
								validation: { asset: true as const },
							},
						},
					},
				},
			],
		},
	],
};
const eventPagesSourceHash = pluginContentHash(
	fixturePluginSource.hash,
	eventPagesManifest,
	manifestCatalogs(eventPagesManifest),
);
const eventRow = (id: string, note: string) => ({
	id,
	note,
	revision: 0,
	orderKey: null,
	userId: "owner",
	orderCreatedAt: null,
	sessionEntityId: null,
	eventSchemaSlug: "logged",
	entityId: "private-entity",
	createdAt: eventPagesTimestamp,
	updatedAt: eventPagesTimestamp,
	occurredAt: eventPagesTimestamp,
	entitySchemaSlug: "private-record",
	eventSchemaPluginId: "private-plugin-id",
	entitySchemaPluginId: "private-plugin-id",
	properties: { note, token: "event-secret", image: { type: "local", key: `permanent/${id}.bin` } },
});

const eventPagesExportLayer = withExportReads((reads) =>
	Layer.effect(BackupExportSnapshot, BackupExportSnapshot.make).pipe(
		Layer.provideMerge(exportDefaults),
		Layer.provideMerge(
			Layer.mergeAll(
				Layer.mock(BackupExportRepository, {
					...exportRepositoryDefaults,
					listCalendarSourceOverrides: () => Effect.succeed([]),
					listReferencedInstallationIds: () => Effect.succeed([]),
				}),
				Layer.mock(DefinitionRepository, {
					getUserSnapshot: () =>
						Effect.succeed(
							buildDefinitionSnapshot(
								mergeManifestDefinitions(
									{
										savedViews: [],
										entitySchemas: [],
										signalSchemas: [],
										calendarSources: [],
										relationshipSchemas: [],
									},
									[{ id: "private-plugin-id", manifest: eventPagesManifest }],
								),
							),
						),
				}),
				Layer.mock(EventsRepository, {
					listUserEventsForBackup: ({ afterId }) => {
						if (afterId === undefined) {
							return Effect.succeed([eventRow("event-1", "first")]);
						}
						return Effect.succeed(afterId === "event-1" ? [eventRow("event-2", "second")] : []);
					},
				}),
				Layer.mock(EntitiesRepository, {
					listGlobalEntitiesByIdsForBackup: () => Effect.succeed([]),
					listUserEntitiesForBackup: (_userId, page) =>
						Effect.succeed(
							page?.afterId === undefined
								? [
										{
											properties: {},
											provider: null,
											externalId: null,
											populatedAt: null,
											id: "private-entity",
											name: "Private entity",
											createdAt: eventPagesTimestamp,
											updatedAt: eventPagesTimestamp,
											entitySchemaSlug: "private-record",
											entitySchemaPluginId: "private-plugin-id",
										},
									]
								: [],
						),
				}),
				Layer.mock(IntegrationsRepository, { listForBackup: () => Effect.succeed([]) }),
				Layer.mock(AutomationsRepository, {
					listNotificationSubscriptionsForBackup: () => Effect.succeed([]),
				}),
				Layer.mock(ManagedAssetsService, {
					verifyManagedAssetOwnership: (ownerUserId, locators) =>
						Effect.succeed(
							locators.map((locator) => ({
								size: 1,
								ownerUserId,
								retiredAt: null,
								key: locator.key,
								provider: locator.type,
								contentType: "image/png",
								sha256: `sha-${locator.key}`,
								createdAt: eventPagesTimestamp,
							})),
						),
				}),
				Layer.mock(PluginRepository, {
					listUnreadablePrivateForUser: () => Effect.succeed([]),
					listActiveSystemPlugins: () =>
						Ref.update(reads.portableReads, (count) => count + 1).pipe(Effect.as([])),
					listCompiledPackageArtifacts: () =>
						Effect.succeed({
							catalogs: {},
							compiledScripts: [],
							source: fixturePluginSource,
							recordedManifest: eventPagesManifest,
						}),
					listPrivateForUser: () =>
						Ref.update(reads.privateReads, (count) => count + 1).pipe(
							Effect.as([
								{
									scripts: [],
									ownerId: userId,
									scope: "user" as const,
									id: "private-plugin-id",
									status: "active" as const,
									manifest: eventPagesManifest,
									contentHash: eventPagesSourceHash,
									activationId: "private-activation",
									packageId: eventPagesManifest.metadata.packageId,
								},
							]),
						),
				}),
				Layer.mock(PluginInstallationRepository, { listHydratedForUser: () => Effect.succeed([]) }),
			),
		),
	),
);

layer(eventPagesExportLayer)((test) => {
	test.effect(
		"reuses one export context across every event page",
		() =>
			Effect.gen(function* () {
				const snapshot = yield* BackupExportSnapshot;
				const prepared = yield* snapshot.prepareExportSnapshot(
					userId,
					eventPagesPath,
					eventPagesRunId,
				);
				const reads = yield* FakeExportReads;
				expect(yield* reads.portableReads).toBe(1);
				expect(yield* reads.privateReads).toBe(1);
				expect(prepared.redactions).toEqual([
					"/events/event-1/properties/token",
					"/events/event-2/properties/token",
				]);
				const fs = yield* FileSystem.FileSystem;
				const eventSection = prepared.sections.find(({ path }) => path === "events.ndjson");
				assert(eventSection !== undefined);
				expect(eventSection.count).toBe(2);
				const eventBytes = yield* fs.readFile(eventSection.filePath);
				const eventHash = new IncrementalSha256();
				eventHash.update(eventBytes);
				expect(eventSection.bytes).toBe(eventBytes.byteLength);
				expect(eventSection.sha256).toBe(eventHash.digest().sha256);
				const written = Array.from(
					decodeNdjson([eventBytes], ARCHIVE_CODECS["events.ndjson"], eventSection.path),
				);
				expect(written.map(({ id }) => id)).toEqual(["event-1", "event-2"]);
				expect(written.map(({ properties }) => properties)).toEqual([
					{ note: "first", image: { type: "local", key: "sha-permanent/event-1.bin" } },
					{ note: "second", image: { type: "local", key: "sha-permanent/event-2.bin" } },
				]);
			}),
		testTimeout,
	);
});
