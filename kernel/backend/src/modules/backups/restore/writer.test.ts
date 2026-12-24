import { expect } from "bun:test";

import { BunCrypto } from "@effect/platform-bun";
import { BackupBadRequest } from "@ryot-io/contract/modules/backups/schemas";
import {
	definitionKey,
	definitionOwner,
	pluginPackageKey,
} from "@ryot-io/contract/modules/plugins/references";
import { PLUGIN_USER_SETTINGS_MAX_BYTES } from "@ryot-io/contract/modules/plugins/user-settings";
import { EntityId, EntitySchemaSlug, UserId } from "@ryot-io/contract/schema/brands";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { fixtureManifest } from "@ryot-io/contract/testing";
import { buildDefinitionSnapshot, type DefinitionSnapshot } from "@ryot-io/definitions/snapshot";
import { mergeManifestDefinitions } from "@ryot-io/definitions/source";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it, layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Ref, Stream } from "effect";

import { managedAssetProperty } from "#lib/domain/managed-asset-writes.test-support";
import { AuthRepository } from "#modules/accounts/auth/repository";
import { ApplicationsRepository } from "#modules/applications/repository";
import { AutomationsRepository } from "#modules/automations/repository";
import { CalendarSourcesRepository } from "#modules/calendar-sources/repository";
import { FoldMarks } from "#modules/derived-values/marks";
import { TranslationsRepository } from "#modules/entities/localization/repository";
import { EntitiesRepository } from "#modules/entities/repository";
import { EventsRepository } from "#modules/events/repository";
import { IntegrationsRepository } from "#modules/integrations/repository";
import { PluginInstallationRepository } from "#modules/plugins/installations/repository";
import { PluginRepository } from "#modules/plugins/packages/repository";
import { revisionPackage } from "#modules/plugins/packages/revision.test-support";
import type { StoredPlugin } from "#modules/plugins/packages/types";
import { pluginUserSettingsTooLargeMessage } from "#modules/plugins/preferences/user-settings-size";
import {
	fixturePluginSource,
	recordedAsBuilt,
	withCatalogs,
} from "#modules/plugins/source.test-support";
import { RelationshipsRepository } from "#modules/relationships/repository";
import { RemindersRepository } from "#modules/reminders/repository";
import { fakeDatabaseSession } from "#testing/effect";

import { emptyArchiveRecords } from "../archive/archive.test-support";
import { archiveError } from "../archive/error";
import {
	type ArchiveEntityDependency,
	type ArchiveEvent,
	archivePluginDefinitionContract,
	type ArchiveRecords,
} from "../archive/schemas";
import { BACKUP_STAGE_BATCH_SIZE } from "../staging";
import {
	memoryStagingLayer,
	preflightFixtureRecords,
	restoreFixtureRecords,
} from "./staging.test-support";
import {
	BackupRestoreWriter,
	resolveBootstrapEntityMappings,
	resolveRequiredPluginIds,
	resolveRestoredInstallationLifecycle,
	resolveRestoredIntegrationDisabled,
	resolveRestoredPluginUserSettings,
} from "./writer";

it.effect(
	"accepts only empty plugin user settings when no schema is available",
	() =>
		Effect.gen(function* () {
			expect(yield* resolveRestoredPluginUserSettings({}, undefined)).toEqual({});
			const invalid = yield* resolveRestoredPluginUserSettings({ enabled: true }, undefined).pipe(
				Effect.flip,
			);
			expect(invalid._tag).toBe("BackupArchiveError");
		}),
	testTimeout,
);

it.effect(
	"rejects restored plugin user settings above the user settings cap",
	() =>
		Effect.gen(function* () {
			const settingsSchema: PropertySchema = {
				unknownKeys: "strict",
				fields: { note: { label: "Note", type: "string", description: "A note" } },
			};
			const oversized = yield* resolveRestoredPluginUserSettings(
				{ note: "x".repeat(PLUGIN_USER_SETTINGS_MAX_BYTES) },
				settingsSchema,
			).pipe(Effect.flip);
			expect(oversized).toMatchObject({
				reason: "invalid_entry",
				message: pluginUserSettingsTooLargeMessage,
			});
		}),
	testTimeout,
);

it("preserves needs-configuration health when the secret was already absent", () => {
	expect(
		resolveRestoredInstallationLifecycle(
			{
				hiddenIntent: true,
				healthReason: null,
				configuredSecretPaths: [],
				incompatibilityReason: null,
				lifecycleIntent: "needs-configuration",
			},
			{ fields: {}, unknownKeys: "strict" },
			false,
			null,
		),
	).toEqual({
		isHidden: true,
		healthReason: null,
		incompatibilityReason: null,
		health: "needs-configuration",
	});
});

it.effect(
	"rejects a missing required system package without selecting a same-name private package",
	() =>
		Effect.gen(function* () {
			const source = revisionPackage("system", "1.0.0", "bottle");
			const packageId = source.manifest.metadata.packageId;
			const required = [
				{
					packageId,
					slug: "system",
					version: "1.0.0",
					contentHash: source.contentHash,
					definitionContract: archivePluginDefinitionContract(source.manifest),
				},
			];
			const installed = [
				{
					...source,
					packageId,
					slug: "system",
					id: "plugin-id",
					ownerId: "owner",
					status: "active",
					scope: "user" as const,
					activationId: "activation",
				},
			];
			const error = yield* resolveRequiredPluginIds(required, installed).pipe(Effect.flip);
			expect(error).toMatchObject({ packageId, requiredVersion: "1.0.0" });
		}),
	testTimeout,
);

it.effect(
	"binds a compatible system revision by package identity, not mutable name or revision text",
	() =>
		Effect.gen(function* () {
			const previous = revisionPackage("whiskey", "v1", "bottle");
			const packageId = previous.manifest.metadata.packageId;
			const next = revisionPackage("renamed", "v2", "bottle", packageId);
			const manifest = {
				...previous.manifest,
				metadata: next.manifest.metadata,
				entitySchemas: previous.manifest.entitySchemas.map((schema) => ({
					...schema,
					propertiesSchema: {
						...schema.propertiesSchema,
						fields: {
							...schema.propertiesSchema.fields,
							note: { description: "Note", type: "string" as const, label: { key: "test.note" } },
						},
					},
				})),
			};
			const installed = {
				...next,
				manifest,
				packageId,
				ownerId: null,
				slug: "renamed",
				status: "active",
				id: "verified-system",
				scope: "system" as const,
				activationId: "activation",
			};
			const required = [
				{
					packageId,
					version: "v1",
					slug: "whiskey",
					contentHash: previous.contentHash,
					definitionContract: archivePluginDefinitionContract(previous.manifest),
				},
			];
			expect([...(yield* resolveRequiredPluginIds(required, [installed]))]).toEqual([
				[pluginPackageKey({ packageId, scope: "system" }), "verified-system"],
			]);
			const incompatible = { ...installed, manifest: { ...manifest, entitySchemas: [] } };
			expect(
				(yield* resolveRequiredPluginIds(required, [incompatible]).pipe(Effect.flip)).packageId,
			).toBe(packageId);
		}),
	testTimeout,
);

it("preserves exported quarantine and hidden intent even when no system conflict remains", () => {
	const state = {
		hiddenIntent: false,
		configuredSecretPaths: [],
		healthReason: "Identity conflict",
		lifecycleIntent: "incompatible" as const,
		incompatibilityReason: "package-identity-conflict" as const,
	};
	expect(resolveRestoredInstallationLifecycle(state, { fields: {} }, false, null)).toEqual({
		isHidden: false,
		health: "incompatible",
		healthReason: "Identity conflict",
		incompatibilityReason: "package-identity-conflict",
	});
});

it("detects nested required installation secrets in objects and arrays", () => {
	const schema = {
		unknownKeys: "strict" as const,
		fields: {
			credentials: {
				label: "Credentials",
				type: "object" as const,
				description: "Credentials",
				properties: {
					token: {
						label: "Token",
						description: "Token",
						secret: true as const,
						type: "string" as const,
						validation: { required: true },
					},
				},
			},
			accounts: {
				label: "Accounts",
				type: "array" as const,
				description: "Accounts",
				items: {
					label: "Account",
					description: "Account",
					type: "object" as const,
					properties: {
						token: {
							label: "Token",
							description: "Token",
							secret: true as const,
							type: "string" as const,
							validation: { required: true as const },
						},
					},
				},
			},
		},
	} satisfies PropertySchema;
	for (const path of ["/credentials/token", "/accounts/0/token"]) {
		expect(
			resolveRestoredInstallationLifecycle(
				{
					healthReason: null,
					hiddenIntent: false,
					lifecycleIntent: "ready",
					incompatibilityReason: null,
					configuredSecretPaths: [path],
				},
				schema,
				false,
				null,
			),
		).toEqual({
			isHidden: true,
			healthReason: null,
			incompatibilityReason: null,
			health: "needs-configuration",
		});
		expect(
			resolveRestoredIntegrationDisabled(
				{ isDisabled: false, configuredSecretPaths: [path] },
				schema,
			),
		).toBe(true);
	}
});

it("keeps integrations enabled when their settings need no reconnection", () => {
	const schema = {
		fields: { endpoint: { type: "string", label: "Endpoint", description: "Endpoint" } },
	} satisfies PropertySchema;
	expect(
		resolveRestoredIntegrationDisabled({ isDisabled: false, configuredSecretPaths: [] }, schema),
	).toBe(false);
});

const provenanceRecords = (
	input: {
		readonly entityKey?: null | string;
		readonly calendarSourceKey?: string;
		readonly dependencyKey?: null | string;
		readonly relationshipKey?: null | string;
		readonly subscriptionKey?: null | string;
	} = {},
): ArchiveRecords => ({
	...emptyArchiveRecords(),
	calendarSourceOverrides:
		input.calendarSourceKey === undefined
			? []
			: [{ isHidden: true, slug: "owner-dates", pluginKey: input.calendarSourceKey }],
	notificationSubscriptions: [
		{
			metadata: null,
			isActive: false,
			signalSchemaSlug: "owner.signal",
			signalSchemaPluginKey:
				input.subscriptionKey === undefined ? "owner-key" : input.subscriptionKey,
		},
	],
	relationships: [
		{
			scope: "user",
			properties: {},
			id: "relationship-id",
			sourceEntityId: "user-entity",
			targetEntityId: "global-entity",
			relationshipSchemaSlug: "owner-link",
			createdAt: "2026-08-23T12:00:00.000Z",
			relationshipSchemaPluginKey:
				input.relationshipKey === undefined ? "owner-key" : input.relationshipKey,
		},
	],
	entities: [
		{
			properties: {},
			provider: null,
			externalId: null,
			populatedAt: null,
			id: "user-entity",
			name: "User entity",
			entitySchemaSlug: "owner-entity",
			createdAt: "2026-08-23T12:00:00.000Z",
			updatedAt: "2026-08-23T12:00:00.000Z",
			entitySchemaPluginKey: input.entityKey === undefined ? "owner-key" : input.entityKey,
		},
	],
	entityDependencies: [
		{
			properties: {},
			provider: null,
			translations: [],
			externalId: null,
			kind: "snapshot",
			populatedAt: null,
			id: "global-entity",
			name: "Global entity",
			identity: { kind: "unmanaged" },
			entitySchemaSlug: "owner-entity",
			createdAt: "2026-08-23T12:00:00.000Z",
			updatedAt: "2026-08-23T12:00:00.000Z",
			entitySchemaPluginKey: input.dependencyKey === undefined ? "owner-key" : input.dependencyKey,
		},
	],
});

const provenanceEntityDefinition: DefinitionSnapshot["entitySchemas"][string] = {
	icon: "box",
	slug: "owner-entity",
	pluginId: "owner-id",
	mergeIdentityProperties: [],
	propertiesSchema: { fields: {} },
	name: { key: "test.owner-entity" },
	eventSchemas: {
		changed: {
			slug: "changed",
			pluginId: "owner-id",
			name: { key: "test.changed" },
			propertiesSchema: { fields: {} },
		},
	},
};

const provenanceDefinitions: DefinitionSnapshot = {
	savedViews: {},
	entitySchemas: {
		[definitionKey("entity", definitionOwner("owner-id"), "owner-entity")]:
			provenanceEntityDefinition,
	},
	relationshipSchemas: {
		[definitionKey("relationship", definitionOwner("owner-id"), "owner-link")]: {
			slug: "owner-link",
			pluginId: "owner-id",
			name: { key: "test.owner-link" },
			propertiesSchema: { fields: {} },
			sourceEntitySchemaSlug: "owner-entity",
			targetEntitySchemaSlug: "owner-entity",
		},
	},
	signalSchemas: {
		[definitionKey("signal", definitionOwner("owner-id"), "owner.signal")]: {
			pluginId: "owner-id",
			slug: "owner.signal",
			catalogState: "active",
			propertiesSchema: { fields: {} },
			audiencePolicy: { kind: "actor" },
			name: { key: "test.owner-signal" },
			notificationHookSlug: "owner.notify",
		},
	},
	calendarSources: {
		[definitionKey("calendar-source", definitionOwner("owner-id"), "owner-dates")]: {
			art: null,
			done: null,
			caption: null,
			icon: "calendar",
			precision: "date",
			startAt: "startAt",
			slug: "owner-dates",
			pluginId: "owner-id",
			name: { key: "test.owner-dates" },
			subject: {
				entityAlias: "entity",
				schemas: [
					{ owner: definitionOwner("owner-id"), slug: EntitySchemaSlug.make("owner-entity") },
				],
			},
			query: {
				from: { alias: "entity", table: "entity" },
				output: {
					type: "rows",
					fields: [
						{ key: "startAt", expr: { type: "column", field: "createdAt", tableAlias: "entity" } },
					],
				},
			},
		},
	},
};

const provenanceEvent = (eventSchemaPluginKey: null | string = "owner-key"): ArchiveEvent => ({
	properties: {},
	id: "event-id",
	eventSchemaPluginKey,
	sessionEntityId: null,
	entityId: "user-entity",
	eventSchemaSlug: "changed",
	orderKey: "event-order-key",
	createdAt: "2026-08-23T12:00:00.000Z",
	updatedAt: "2026-08-23T12:00:00.000Z",
	occurredAt: "2026-08-23T12:00:00.000Z",
	orderCreatedAt: "2026-08-23T12:00:00.000Z",
});

type RestoreEntityInput = Parameters<EntitiesRepository["Service"]["insertMany"]>[0][number];
type RestoreEventInput = { readonly references?: ReadonlyArray<unknown> } & Parameters<
	EventsRepository["Service"]["insertMany"]
>[0][number];

class FakeRestorePersistence extends Context.Service<
	FakeRestorePersistence,
	{
		readonly eventBatchSizes: Effect.Effect<ReadonlyArray<number>>;
		readonly restoredPublishers: Effect.Effect<ReadonlyArray<null | string>>;
		readonly restoredEvents: Effect.Effect<ReadonlyArray<RestoreEventInput>>;
		readonly restoredEntities: Effect.Effect<ReadonlyArray<RestoreEntityInput>>;
	}
>()("@ryot-io/kernel-backend/modules/backups/restore/writer.test/FakeRestorePersistence") {}

const eventSchema = {
	pluginId: null,
	slug: "review",
	name: { key: "test.review" },
	propertiesSchema: { fields: {} },
};
const bootstrapEntitySchema = {
	pluginId: null,
	icon: "record",
	slug: "bootstrap-entity",
	mergeIdentityProperties: [],
	propertiesSchema: { fields: {} },
	eventSchemas: { review: eventSchema },
	name: { key: "test.bootstrap-entity" },
};

const archivedEvent = (id: string): ArchiveEvent => ({
	id,
	orderKey: id,
	properties: {},
	sessionEntityId: null,
	eventSchemaSlug: "review",
	eventSchemaPluginKey: null,
	entityId: "archived-bootstrap",
	createdAt: "2026-08-23T12:00:00.000Z",
	updatedAt: "2026-08-23T12:00:00.000Z",
	occurredAt: "2026-08-23T12:00:00.000Z",
	orderCreatedAt: "2026-08-23T12:00:00.000Z",
});

const restoreArchivedEvents = (
	events: ReadonlyArray<ArchiveEvent>,
	propertiesSchema: PropertySchema = eventSchema.propertiesSchema,
	pluginPublisher: null | string = null,
) =>
	Effect.gen(function* () {
		const records: ArchiveRecords = {
			...emptyArchiveRecords(pluginPublisher),
			entities: [
				{
					properties: {},
					provider: null,
					externalId: null,
					populatedAt: null,
					id: "archived-bootstrap",
					name: "Bootstrap entity",
					entitySchemaPluginKey: null,
					entitySchemaSlug: "bootstrap-entity",
					createdAt: "2026-08-23T12:00:00.000Z",
					updatedAt: "2026-08-23T12:00:00.000Z",
				},
			],
		};
		return yield* restoreFixtureRecords(
			UserId.make("user-id"),
			records,
			new Map(),
			{ sha256: "", count: events.length, read: () => Stream.fromIterable(events) },
			new Map(),
			{
				savedViews: {},
				signalSchemas: {},
				calendarSources: {},
				relationshipSchemas: {},
				entitySchemas: {
					[definitionKey("entity", definitionOwner(null), "bootstrap-entity")]: {
						...bootstrapEntitySchema,
						eventSchemas: { review: { ...eventSchema, propertiesSchema } },
					},
				},
			},
		);
	});

const listedEntity = {
	properties: {},
	name: "Restored",
	externalId: null,
	providerId: null,
	populatedAt: null,
	entitySchemaPluginId: null,
	id: EntityId.make("restored"),
	createdAt: "2026-08-23T12:00:00.000Z",
	updatedAt: "2026-08-23T12:00:00.000Z",
	entitySchemaSlug: EntitySchemaSlug.make("bootstrap-entity"),
};

const restoreWriterLayer = (
	options: {
		readonly duplicateEvents?: boolean;
		readonly assetOwnerUserId?: string;
		readonly activeSystemPlugins?: ReadonlyArray<StoredPlugin>;
	} = {},
) =>
	Layer.provideMerge(
		Layer.effect(BackupRestoreWriter, BackupRestoreWriter.make).pipe(
			Layer.provide(Layer.mock(ApplicationsRepository, { defaultFor: () => Effect.succeed(null) })),
			Layer.provideMerge(
				Layer.mergeAll(
					options.assetOwnerUserId === undefined
						? fakeDatabaseSession({})
						: fakeDatabaseSession({
								select: () => ({
									from: () => ({
										where: () => ({
											orderBy: () => ({
												for: () =>
													Effect.succeed([
														{
															retiredAt: null,
															key: restoredAsset.key,
															provider: restoredAsset.type,
															ownerUserId: options.assetOwnerUserId,
														},
													]),
											}),
										}),
									}),
								}),
							}),
					memoryStagingLayer,
					Layer.mock(PluginRepository, {
						listPrivateForUser: () => Effect.succeed([]),
						listSystemPublishers: () => Effect.succeed(["shipped"]),
						listActiveSystemPlugins: () => Effect.succeed([...(options.activeSystemPlugins ?? [])]),
					}),
					Layer.unwrap(
						Effect.gen(function* () {
							const restoredPublishers = yield* Ref.make<ReadonlyArray<null | string>>([]);
							const eventBatchSizes = yield* Ref.make<ReadonlyArray<number>>([]);
							const restoredEvents = yield* Ref.make<ReadonlyArray<RestoreEventInput>>([]);
							const restoredEntities = yield* Ref.make<ReadonlyArray<RestoreEntityInput>>([]);
							return Layer.mergeAll(
								Layer.succeed(FakeRestorePersistence, {
									restoredEvents: Ref.get(restoredEvents),
									eventBatchSizes: Ref.get(eventBatchSizes),
									restoredEntities: Ref.get(restoredEntities),
									restoredPublishers: Ref.get(restoredPublishers),
								}),
								Layer.mock(EntitiesRepository, {
									findUserEntitiesWithoutProvenance: () => Effect.succeed(new Map()),
									replaceGlobalEntity: () => Effect.succeed({ contentGeneration: 1 }),
									reserveGlobalEntity: (input) => Effect.succeed({ id: input.id, inserted: true }),
									insertMany: (inserted) =>
										Ref.update(restoredEntities, (all) => [...all, ...inserted]).pipe(
											Effect.as(inserted.map(() => listedEntity)),
										),
								}),
								Layer.mock(EventsRepository, {
									insertReferences: () => Effect.void,
									insertMany: (batch) =>
										Ref.update(eventBatchSizes, (all) => [...all, batch.length]).pipe(
											Effect.andThen(Ref.update(restoredEvents, (all) => [...all, ...batch])),
											Effect.as(options.duplicateEvents ? [] : [...batch]),
										),
								}),
								Layer.mock(AuthRepository, {
									setPortableProfile: (_userId, profile) =>
										Ref.update(restoredPublishers, (all) => [...all, profile.pluginPublisher]).pipe(
											Effect.as(true),
										),
								}),
							);
						}),
					),
					Layer.mock(TranslationsRepository, {
						insertMany: (translations) =>
							options.assetOwnerUserId === undefined || translations.length === 0
								? Effect.void
								: Effect.die("A rejected translation must not be restored"),
					}),
					Layer.mock(RelationshipsRepository, { insertMany: () => Effect.succeed([]) }),
					Layer.mock(FoldMarks, {}),
					Layer.mock(RemindersRepository, {}),
					Layer.mock(AutomationsRepository, {}),
					Layer.mock(IntegrationsRepository, {}),
					Layer.mock(CalendarSourcesRepository, {}),
					Layer.mock(PluginInstallationRepository, {}),
				),
			),
		),
		BunCrypto.layerSecureRandom,
	);

layer(restoreWriterLayer())((test) => {
	test.effect(
		"preflights all qualified schema provenance including streamed events",
		() =>
			Effect.gen(function* () {
				const pluginIds = new Map([
					["owner-key", "owner-id"],
					["foreign-key", "foreign-id"],
				]);
				const cases = [
					{
						records: provenanceRecords(),
						event: provenanceEvent(null),
						name: "plugin-owned event with null key",
					},
					{
						name: "entity",
						event: provenanceEvent(),
						records: provenanceRecords({ entityKey: "foreign-key" }),
					},
					{
						event: provenanceEvent(),
						name: "unmanaged dependency",
						records: provenanceRecords({ dependencyKey: "foreign-key" }),
					},
					{
						name: "relationship",
						event: provenanceEvent(),
						records: provenanceRecords({ relationshipKey: "foreign-key" }),
					},
					{
						name: "subscription",
						event: provenanceEvent(),
						records: provenanceRecords({ subscriptionKey: "foreign-key" }),
					},
					{
						event: provenanceEvent(),
						name: "calendar source with a foreign owner",
						records: provenanceRecords({ calendarSourceKey: "foreign-key" }),
					},
				] as const;
				for (const testCase of cases) {
					const error = yield* preflightFixtureRecords(
						UserId.make("recipient"),
						testCase.records,
						{ count: 1, sha256: "", read: () => Stream.make(testCase.event) },
						pluginIds,
						provenanceDefinitions,
						[],
					).pipe(Effect.flip);
					expect(error.message, testCase.name).toMatch(
						/wrong plugin owner|unmapped plugin key|unavailable/,
					);
				}
				yield* preflightFixtureRecords(
					UserId.make("recipient"),
					provenanceRecords({ calendarSourceKey: "owner-key" }),
					{ count: 1, sha256: "", read: () => Stream.make(provenanceEvent()) },
					pluginIds,
					provenanceDefinitions,
					[],
				);
			}),
		testTimeout,
	);

	test.effect(
		"rejects private-owned global snapshots during preflight",
		() =>
			Effect.gen(function* () {
				const packageValue = revisionPackage("whiskey", "v1", "bottle");
				const packageId = packageValue.manifest.metadata.packageId;
				const key = pluginPackageKey({ packageId, scope: "user" });
				const dependency = provenanceRecords().entityDependencies[0];
				assert(dependency);
				const records: ArchiveRecords = {
					...emptyArchiveRecords(),
					entityDependencies: [
						{ ...dependency, entitySchemaSlug: "bottle", entitySchemaPluginKey: key },
					],
					privatePlugins: [
						recordedAsBuilt(
							withCatalogs({
								key,
								packageId,
								version: "v1",
								compiledScripts: [],
								contentHash: "a".repeat(64),
								manifest: packageValue.manifest,
								source: fixturePluginSource.files,
							}),
						),
					],
				};
				const error = yield* preflightFixtureRecords(
					UserId.make("recipient"),
					records,
					{ count: 0, sha256: "", read: () => Stream.empty },
					new Map([[key, "private-owner"]]),
					provenanceDefinitions,
					[],
				).pipe(Effect.flip);
				expect(error.message).toContain("private entity cannot request global scope");
			}),
		testTimeout,
	);
});

const systemProviderPlugin = revisionPackage("shared", "v1", "bottle");
layer(
	restoreWriterLayer({
		activeSystemPlugins: [
			{
				...systemProviderPlugin,
				ownerId: null,
				scope: "system",
				status: "active",
				id: "system-owner",
				activationId: "system-activation",
				packageId: systemProviderPlugin.manifest.metadata.packageId,
			},
		],
	}),
)((test) => {
	test.effect(
		"rejects user entities with system-provider provenance during preflight",
		() =>
			Effect.gen(function* () {
				const source = systemProviderPlugin;
				const packageId = source.manifest.metadata.packageId;
				const key = pluginPackageKey({ packageId, scope: "system" });
				const entity = provenanceRecords().entities[0];
				assert(entity);
				const records: ArchiveRecords = {
					...emptyArchiveRecords(),
					entities: [
						{
							...entity,
							externalId: "external",
							entitySchemaSlug: "bottle",
							entitySchemaPluginKey: key,
							properties: { kind: "one", name: "Private" },
							provider: { pluginKey: key, providerSlug: "shared-provider" },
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
						[{ id: "system-owner", manifest: source.manifest }],
					),
				);
				const exit = yield* Effect.exit(
					preflightFixtureRecords(
						UserId.make("recipient"),
						records,
						{ count: 0, sha256: "", read: () => Stream.empty },
						new Map([[key, "system-owner"]]),
						definitions,
						[
							{
								packageId,
								version: "v1",
								contentHash: source.contentHash,
								definitionContract: archivePluginDefinitionContract(source.manifest),
							},
						],
					),
				);
				assertExitFails(
					exit,
					archiveError("invalid_entry", "Backup user entity cannot use a system provider"),
				);
			}),
		testTimeout,
	);
});

const bootstrapEntity = (
	id: string,
	overrides: Partial<
		Pick<
			ArchiveRecords["entities"][number],
			"name" | "properties" | "externalId" | "entitySchemaSlug" | "entitySchemaPluginKey"
		>
	> = {},
) => ({
	id,
	provider: null,
	externalId: null,
	name: "Arbitrary name",
	properties: { arbitrary: true },
	entitySchemaPluginKey: "plugin-key",
	entitySchemaSlug: "arbitrary-schema",
	...overrides,
});

const targetBootstrapEntity = (
	id: string,
	entitySchemaPluginId: string,
	overrides: Parameters<typeof bootstrapEntity>[1] = {},
) => ({ ...bootstrapEntity(id, overrides), provider: null, entitySchemaPluginId });

it.effect(
	"does not map provider-backed or externally identified rows",
	() =>
		Effect.gen(function* () {
			expect(
				yield* resolveBootstrapEntityMappings(
					[
						bootstrapEntity("archived-bootstrap"),
						bootstrapEntity("archived-other-plugin", { entitySchemaPluginKey: "other-key" }),
						bootstrapEntity("archived-provenanced", { externalId: "external" }),
					],
					[
						targetBootstrapEntity("target-bootstrap", "target-plugin-id"),
						targetBootstrapEntity("target-other-plugin", "other-plugin-id"),
						targetBootstrapEntity("target-provenanced", "target-plugin-id", {
							externalId: "external",
						}),
					],
					new Map([
						["plugin-key", "target-plugin-id"],
						["other-key", "other-archive-plugin-id"],
					]),
				),
			).toEqual<unknown>(new Map([["archived-bootstrap", "target-bootstrap"]]));
		}),
	testTimeout,
);

layer(restoreWriterLayer())((test) => {
	test.effect(
		"restores no publisher that is reserved or belongs to system plugins",
		() =>
			Effect.gen(function* () {
				for (const publisher of ["ryot", "shipped", "restored"]) {
					yield* restoreArchivedEvents([], undefined, publisher);
				}
				expect(yield* (yield* FakeRestorePersistence).restoredPublishers).toEqual([
					null,
					null,
					"restored",
				]);
			}),
		testTimeout,
	);
});

layer(restoreWriterLayer())((test) => {
	test.effect(
		"restores nested source facts while remapping required occurrence references",
		() =>
			Effect.gen(function* () {
				const propertiesSchema: PropertySchema = {
					fields: {
						sourceRun: { type: "string", label: "Source run", description: "Source identity" },
						calendarDate: { type: "date", label: "Date", description: "Recorded calendar date" },
						basis: {
							type: "object",
							label: "Basis",
							description: "Frozen source quantity",
							properties: {
								unit: { label: "Unit", type: "string", description: "Recorded unit" },
								total: { type: "number", label: "Total", description: "Recorded total" },
							},
						},
						groups: {
							type: "array",
							label: "Groups",
							description: "Ordered occurrence evidence",
							items: {
								type: "object",
								label: "Group",
								description: "Retained group",
								properties: {
									note: { label: "Note", type: "string", description: "Opaque source text" },
									entityIds: {
										type: "array",
										label: "References",
										description: "Retained identities",
										items: {
											type: "string",
											label: "Reference",
											description: "Retained entity",
											reference: { required: true, kind: "entity-id" },
										},
									},
								},
							},
						},
					},
				};
				const properties = {
					calendarDate: "2026-02-03",
					sourceRun: "source-run-untouched",
					basis: { total: 12.5, unit: "units" },
					groups: [
						{ note: "archived-bootstrap", entityIds: ["archived-bootstrap", "archived-bootstrap"] },
						{ note: "empty", entityIds: [] },
					],
				};
				yield* restoreArchivedEvents(
					[{ ...archivedEvent("source-event"), properties, sessionEntityId: "archived-bootstrap" }],
					propertiesSchema,
				);
				const restored = yield* FakeRestorePersistence;
				const [entity] = yield* restored.restoredEntities;
				assert(entity?.id);
				const [event] = yield* restored.restoredEvents;
				expect(event).toMatchObject({ entityId: entity.id, sessionEntityId: entity.id });
				expect(event?.properties).toEqual({
					calendarDate: "2026-02-03",
					sourceRun: "source-run-untouched",
					basis: { total: 12.5, unit: "units" },
					groups: [
						{ note: "archived-bootstrap", entityIds: [entity.id, entity.id] },
						{ note: "empty", entityIds: [] },
					],
				});
				expect(entity.id).not.toBe("archived-bootstrap");
			}),
		testTimeout,
	);
});

layer(restoreWriterLayer())((test) => {
	test.effect(
		"remaps optional event reference cycles across pages and drops missing targets",
		() =>
			Effect.gen(function* () {
				yield* restoreArchivedEvents(
					[
						{ ...archivedEvent("note-kept"), properties: { about: "occurrence" } },
						...Array.from({ length: BACKUP_STAGE_BATCH_SIZE }, (_, index) =>
							archivedEvent(`nx-filler-${index}`),
						),
						{ ...archivedEvent("occurrence"), properties: { about: "note-kept" } },
						{ ...archivedEvent("note-dropped"), properties: { text: "Kept", about: "absent" } },
					],
					{
						fields: {
							text: { label: "Text", type: "string", description: "Opaque text" },
							about: {
								type: "string",
								label: "About",
								description: "Referenced event",
								reference: { kind: "event-id" },
							},
						},
					},
				);
				const restored = yield* (yield* FakeRestorePersistence).restoredEvents;
				const byOrder = new Map(restored.map((event) => [event.orderKey, event]));
				const occurrence = byOrder.get("occurrence");
				assert(occurrence?.id);
				expect(byOrder.get("note-kept")).toMatchObject({
					properties: { about: occurrence.id },
					references: [{ property: "about", referencedEventId: occurrence.id }],
				});
				expect(occurrence.properties).toEqual({ about: byOrder.get("note-kept")?.id });
				expect(byOrder.get("note-dropped")).toMatchObject({
					references: [],
					properties: { text: "Kept" },
				});
				expect(byOrder.get("note-dropped")?.properties).not.toHaveProperty("about");
			}),
		testTimeout,
	);
});

layer(restoreWriterLayer())((test) => {
	test.effect(
		"rejects an unmapped required nested entity before inserting archived events",
		() =>
			Effect.gen(function* () {
				const error = yield* restoreArchivedEvents(
					[{ ...archivedEvent("source-event"), properties: { references: ["missing-entity"] } }],
					{
						fields: {
							references: {
								type: "array",
								label: "References",
								description: "Retained entity identities",
								items: {
									type: "string",
									label: "Reference",
									description: "Retained entity",
									reference: { required: true, kind: "entity-id" },
								},
							},
						},
					},
				).pipe(Effect.flip);
				expect(error).toMatchObject({
					_tag: "BackupArchiveError",
					reason: "missing_reference_mapping",
				});
				expect(yield* (yield* FakeRestorePersistence).restoredEvents).toEqual([]);
			}),
		testTimeout,
	);
});

const archivedAsset = { type: "s3" as const, key: "archived/asset.png" };
const restoredAsset = { type: "s3" as const, key: "permanent/restored-asset.png" };
const assetPluginId = "asset-system-plugin";
const assetPluginKey = "asset-system-key";
const assetSchemaSlug = "asset-dependency";
const assetPropertiesSchema: PropertySchema = {
	fields: {
		image: managedAssetProperty,
		title: { type: "string", label: "Title", description: "Title" },
	},
};
const assetPageManifest = fixtureManifest();
const assetSystemPlugin: StoredPlugin = {
	scripts: [],
	ownerId: null,
	scope: "system",
	status: "active",
	id: assetPluginId,
	contentHash: "asset-hash",
	activationId: "asset-activation",
	packageId: assetPageManifest.metadata.packageId,
	manifest: {
		...assetPageManifest,
		client: {
			homeView: null,
			exports: {
				summary: {
					kind: "page",
					entry: "client/summary.tsx",
					automaticEntityPresentations: false,
					settingsSchema: { unknownKeys: "strict", fields: { image: managedAssetProperty } },
				},
			},
		},
	},
};
const assetDefinitions: DefinitionSnapshot = {
	savedViews: {},
	signalSchemas: {},
	calendarSources: {},
	relationshipSchemas: {},
	entitySchemas: {
		[definitionKey("entity", definitionOwner(assetPluginId), assetSchemaSlug)]: {
			icon: "box",
			eventSchemas: {},
			slug: assetSchemaSlug,
			pluginId: assetPluginId,
			mergeIdentityProperties: [],
			name: { key: "test.asset-dependency" },
			propertiesSchema: assetPropertiesSchema,
		},
	},
};
type EntitySnapshot = Extract<ArchiveEntityDependency, { readonly kind: "snapshot" }>;

const assetDependency = (
	properties: EntitySnapshot["properties"],
	translations: EntitySnapshot["translations"] = [],
): EntitySnapshot => ({
	properties,
	translations,
	provider: null,
	kind: "snapshot",
	populatedAt: null,
	name: "Dependency",
	id: "asset-dependency",
	externalId: "asset-external",
	entitySchemaSlug: assetSchemaSlug,
	entitySchemaPluginKey: assetPluginKey,
	createdAt: "2026-08-23T12:00:00.000Z",
	updatedAt: "2026-08-23T12:00:00.000Z",
	identity: {
		kind: "bootstrap",
		pluginKey: assetPluginKey,
		externalId: "asset-external",
		entitySchemaSlug: assetSchemaSlug,
	},
});
const restoreAssetRecords = (records: ArchiveRecords) =>
	restoreFixtureRecords(
		UserId.make("user-id"),
		records,
		new Map([[`${archivedAsset.type}:${archivedAsset.key}`, restoredAsset]]),
		{ count: 0, sha256: "", read: () => Stream.empty },
		new Map([[assetPluginKey, assetPluginId]]),
		assetDefinitions,
	).pipe(Effect.exit);
const assetForbidden = new BackupBadRequest({ reason: { code: "asset-forbidden" } });

layer(
	restoreWriterLayer({ assetOwnerUserId: "user-id", activeSystemPlugins: [assetSystemPlugin] }),
)((test) => {
	test.effect(
		"rejects a restored global dependency that carries a managed asset",
		() =>
			Effect.gen(function* () {
				assertExitFails(
					yield* restoreAssetRecords({
						...emptyArchiveRecords(),
						entityDependencies: [assetDependency({ title: "Shared", image: archivedAsset })],
					}),
					assetForbidden,
				);
			}),
		testTimeout,
	);

	test.effect(
		"rejects a restored global-dependency translation that carries a managed asset",
		() =>
			Effect.gen(function* () {
				assertExitFails(
					yield* restoreAssetRecords({
						...emptyArchiveRecords(),
						entityDependencies: [
							assetDependency({ title: "Shared" }, [
								{
									language: "es",
									populatedAt: null,
									name: "Compartido",
									properties: { image: archivedAsset },
									createdAt: "2026-08-23T12:00:00.000Z",
									updatedAt: "2026-08-23T12:00:00.000Z",
								},
							]),
						],
					}),
					assetForbidden,
				);
			}),
		testTimeout,
	);
});
