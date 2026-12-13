import { describe, expect } from "bun:test";

import { BunCrypto, BunFileSystem } from "@effect/platform-bun";
import { DbError } from "@ryot-io/contract/errors";
import { BackupBadRequest } from "@ryot-io/contract/modules/backups/schemas";
import { dataJsonSource } from "@ryot-io/contract/modules/imports/data-json";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import {
	definitionKey,
	definitionOwner,
	pluginPackageKey,
} from "@ryot-io/contract/modules/plugins/references";
import { PLUGIN_USER_SETTINGS_MAX_BYTES } from "@ryot-io/contract/modules/plugins/user-settings";
import { encodeEntitySourceReference } from "@ryot-io/contract/modules/ryotql/entity-source";
import {
	BackupRunId,
	EntityId,
	EntitySchemaSlug,
	IntegrationWebhookToken,
	PluginId,
	RelationshipId,
	RelationshipSchemaSlug,
	SavedViewId,
	SignalSchemaSlug,
	UserId,
} from "@ryot-io/contract/schema/brands";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import { fixtureManifest, manifestCatalogs } from "@ryot-io/contract/testing";
import { buildDefinitionSnapshot, type DefinitionSnapshot } from "@ryot-io/definitions/snapshot";
import { mergeManifestDefinitions } from "@ryot-io/definitions/source";
import {
	ascending,
	column,
	document,
	field,
	literal,
	pluginId,
	rows,
	table,
} from "@ryot-io/ryotql";
import { parameters } from "@ryot-io/ryotql/authoring";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { anyOf, arrayContaining } from "@ryot-io/testing/matchers";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { it, layer } from "@voila.dev/effect-bun-test";
import { and, count, eq, sql } from "drizzle-orm";
import { Context, DateTime, Effect, FileSystem, Layer, Ref, Schema, Stream } from "effect";

import { managedAssetProperty } from "#lib/domain/managed-asset-writes.test-support";
import { AuthRepository } from "#modules/accounts/auth/repository";
import { ApplicationsRepository } from "#modules/applications/repository";
import { ManagedAssetsService } from "#modules/assets/storage/managed-assets";
import { AssistantProviderRepository } from "#modules/assistant/provider-repository";
import { AssistantRepository } from "#modules/assistant/repository";
import { AutomationsRepository } from "#modules/automations/repository";
import { CalendarSourcesRepository } from "#modules/calendar-sources/repository";
import { FoldMarks } from "#modules/derived-values/marks";
import { TranslationsRepository } from "#modules/entities/localization/repository";
import { EntitiesRepository } from "#modules/entities/repository";
import { EventsRepository, RESTORE_EVENT_BATCH_SIZE } from "#modules/events/repository";
import { IntegrationsRepository } from "#modules/integrations/repository";
import { ClientArtifactsRepository } from "#modules/pages/bundles/repository";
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
import type { NormalizedPlugin, StoredPlugin } from "#modules/plugins/packages/types";
import { pluginUserSettingsTooLargeMessage } from "#modules/plugins/preferences/user-settings-size";
import {
	fixturePluginSource,
	normalizeInMemorySource,
	recordedAsBuilt,
	withCatalogs,
} from "#modules/plugins/source.test-support";
import { PublicationsRepository } from "#modules/publications/repository";
import { RelationshipsRepository } from "#modules/relationships/repository";
import { RemindersRepository } from "#modules/reminders/repository";
import { SavedViewsRepository } from "#modules/saved-views/repository";
import { DatabaseSession } from "#platform/db/session";
import { JobQueue } from "#platform/jobs/queue";
import * as tables from "#schema/tables/combined";
import { fakeDatabaseSession, makeAppConfigLayer } from "#testing/effect";

import { createArchiveStream, validateArchiveStream } from "../archive/archive";
import {
	collectExportFixtureRecords,
	collectFixtureRecords,
} from "../archive/archive.test-support";
import { archiveError } from "../archive/error";
import {
	type ArchiveEntitySnapshot,
	ArchiveEvent,
	archivePluginDefinitionContract,
	type ArchiveRecords,
} from "../archive/schemas";
import { BackupExportSnapshot } from "../export/snapshot";
import { publicationDefinition, publicationFields } from "../publications.test-support";
import { BackupStaging } from "../staging";
import { memoryStagingLayer, restoreFixtureRecords } from "./staging.test-support";
import {
	assertDependencySchemaOwnership,
	BackupRestoreWriter,
	preflightProvenance,
	resolveBootstrapEntityMappings,
	resolveRequiredPluginIds,
	resolveRestoredInstallationLifecycle,
	resolveRestoredIntegrationDisabled,
	resolveRestoredPluginUserSettings,
	selectTranslationsForRestore,
} from "./writer";

const manifestsByKey = (
	records: ReadonlyArray<{ readonly key: string; readonly manifest: PluginManifest }>,
) => Object.fromEntries(records.map(({ key, manifest }) => [key, stableStringify(manifest)]));

const fixedDate = new Date("2026-10-01T00:00:00.000Z");
const logicalOrderCreatedAt = {
	A: new Date("2026-09-17T00:00:00.000Z"),
	B: new Date("2026-09-18T00:00:00.000Z"),
} as const;

it("keeps restored installations inactive when required secrets were redacted", () => {
	expect(
		resolveRestoredInstallationLifecycle(
			{
				healthReason: null,
				hiddenIntent: false,
				lifecycleIntent: "ready",
				incompatibilityReason: null,
				configuredSecretPaths: ["/token"],
			},
			{
				unknownKeys: "strict",
				fields: {
					token: {
						secret: true,
						type: "string",
						description: "Token",
						label: { key: "test.token" },
						validation: { required: true },
					},
				},
			},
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
	"validates restored plugin user settings and permits empty settings without a schema",
	() =>
		Effect.gen(function* () {
			const settingsSchema: PropertySchema = {
				unknownKeys: "strict",
				fields: {
					enabled: { type: "boolean", label: "Enabled", description: "Enable the preference" },
				},
			};
			expect(yield* resolveRestoredPluginUserSettings({ enabled: true }, settingsSchema)).toEqual({
				enabled: true,
			});
			expect(yield* resolveRestoredPluginUserSettings({}, undefined)).toEqual({});
			const invalid = yield* resolveRestoredPluginUserSettings({ enabled: true }, undefined).pipe(
				Effect.flip,
			);
			expect(invalid._tag).toBe("BackupArchiveError");
			const invalidValue = yield* resolveRestoredPluginUserSettings(
				{ enabled: "yes" },
				settingsSchema,
			).pipe(Effect.flip);
			expect(invalidValue._tag).toBe("BackupArchiveError");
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
			expect(
				yield* resolveRestoredPluginUserSettings(
					{ note: "x".repeat(PLUGIN_USER_SETTINGS_MAX_BYTES - 64) },
					settingsSchema,
				),
			).toEqual({ note: "x".repeat(PLUGIN_USER_SETTINGS_MAX_BYTES - 64) });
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

it("restores a private installation this release can't run as incompatible with the reason", () => {
	for (const reason of ["rebuild-required", "ryot-upgrade-required"] as const) {
		expect(
			resolveRestoredInstallationLifecycle(
				{
					healthReason: null,
					hiddenIntent: false,
					lifecycleIntent: "ready",
					configuredSecretPaths: [],
					incompatibilityReason: null,
				},
				{ fields: {} },
				false,
				reason,
			),
		).toEqual({
			isHidden: false,
			healthReason: null,
			health: "incompatible",
			incompatibilityReason: reason,
		});
	}
});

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
	expect(
		resolveRestoredInstallationLifecycle(
			{ ...state, hiddenIntent: true, lifecycleIntent: "ready", incompatibilityReason: null },
			{ fields: {} },
			false,
			"package-identity-conflict",
		),
	).toMatchObject({
		isHidden: true,
		health: "incompatible",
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

it("restores integrations with OAuth connection settings disabled", () => {
	const schema = {
		fields: {
			endpoint: { type: "string", label: "Endpoint", description: "Endpoint" },
			account: {
				type: "string",
				label: "Account",
				description: "Linked account",
				format: { provider: "account", kind: "oauth-connection" },
			},
		},
	} satisfies PropertySchema;
	expect(
		resolveRestoredIntegrationDisabled(
			{ isDisabled: false, configuredSecretPaths: ["/account"] },
			schema,
		),
	).toBe(true);
	expect(
		resolveRestoredIntegrationDisabled(
			{ isDisabled: false, configuredSecretPaths: [] },
			{ fields: { endpoint: schema.fields.endpoint } },
		),
	).toBe(false);
});

it.effect(
	"rejects a crafted provider dependency whose schema belongs to another plugin",
	() =>
		assertDependencySchemaOwnership(
			{
				properties: {},
				id: "global-id",
				name: "Crafted",
				translations: [],
				kind: "snapshot",
				populatedAt: null,
				externalId: "external-id",
				entitySchemaSlug: "foreign-schema",
				createdAt: "2026-08-23T12:00:00.000Z",
				updatedAt: "2026-08-23T12:00:00.000Z",
				entitySchemaPluginKey: "provider-owner",
				provider: { providerSlug: "provider", pluginKey: "provider-owner" },
				identity: { kind: "provider", providerSlug: "provider", pluginKey: "provider-owner" },
			},
			"foreign-owner",
		).pipe(
			Effect.flip,
			Effect.tap((error) => Effect.sync(() => expect(error.message).toContain("not owned"))),
		),
	testTimeout,
);

const provenanceEntity = table("entity", "owner-entity");
const provenanceQuery = document({
	savedView: rows(provenanceEntity, {
		orderBy: [ascending(column(provenanceEntity, "name"))],
		fields: [
			field("id", column(provenanceEntity, "id")),
			field("name", column(provenanceEntity, "name")),
		],
	}),
});
const provenanceRecords = (
	input: {
		readonly builtinView?: boolean;
		readonly publication?: unknown;
		readonly viewKey?: null | string;
		readonly entityKey?: null | string;
		readonly calendarSourceKey?: string;
		readonly dependencyKey?: null | string;
		readonly relationshipKey?: null | string;
		readonly subscriptionKey?: null | string;
	} = {},
): ArchiveRecords => ({
	reminders: [],
	foldValues: [],
	integrations: [],
	installations: [],
	privatePlugins: [],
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
	profile: {
		image: null,
		name: "User",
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
	publications:
		input.publication === undefined
			? []
			: [
					{
						icon: "share",
						description: null,
						title: "Published",
						showOwnerName: false,
						id: "publication-id",
						...publicationFields(input.publication),
						createdAt: "2026-08-23T12:00:00.000Z",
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
	savedViews: [
		input.builtinView
			? {
					sortOrder: 0,
					isBuiltin: true,
					isHidden: false,
					slug: "owner-view",
					id: "saved-view-id",
					kind: "builtin-override",
					pluginKey: input.viewKey === undefined ? "owner-key" : input.viewKey,
				}
			: {
					sortOrder: 0,
					icon: "list",
					arguments: {},
					kind: "custom",
					isHidden: false,
					isBuiltin: false,
					name: "Owner view",
					id: "saved-view-id",
					slug: "archived-user-view",
					dataSources: provenanceQuery,
					createdAt: "2026-08-23T12:00:00.000Z",
					updatedAt: "2026-08-23T12:00:00.000Z",
					renderer: { kind: "kernel", name: "results-table" },
					pluginKey: input.viewKey === undefined ? "owner-key" : input.viewKey,
					settings: {
						pageSize: 50,
						entityLink: null,
						rowKeyFields: ["id"],
						sourceName: "savedView",
						columns: [{ field: "name", label: "Name", displayKind: "text" }],
					},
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
	savedViews: {
		[definitionKey("saved-view", definitionOwner("owner-id"), "owner-view")]: {
			icon: "list",
			sortOrder: 0,
			settings: {},
			slug: "owner-view",
			pluginId: "owner-id",
			dataSources: provenanceQuery,
			name: { key: "test.owner-view" },
			renderer: { kind: "kernel", name: "entity-browser" },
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

it.effect(
	"preflights all qualified schema provenance including streamed events",
	() =>
		Effect.gen(function* () {
			const pluginIds = new Map([
				["owner-key", "owner-id"],
				["foreign-key", "foreign-id"],
			]);
			const cases = [
				{
					event: provenanceEvent(),
					name: "plugin-owned entity with null key",
					records: provenanceRecords({ entityKey: null }),
				},
				{
					event: provenanceEvent(),
					name: "plugin-owned relationship with null key",
					records: provenanceRecords({ relationshipKey: null }),
				},
				{
					event: provenanceEvent(),
					name: "plugin-owned builtin view with null key",
					records: provenanceRecords({ viewKey: null, builtinView: true }),
				},
				{
					event: provenanceEvent(),
					name: "plugin-owned subscription with null key",
					records: provenanceRecords({ subscriptionKey: null }),
				},
				{
					records: provenanceRecords(),
					event: provenanceEvent(null),
					name: "plugin-owned event with null key",
				},
				{
					event: provenanceEvent(),
					records: provenanceRecords(),
					name: "kernel entity with plugin key",
					definitions: {
						...provenanceDefinitions,
						entitySchemas: { "owner-entity": { ...provenanceEntityDefinition, pluginId: null } },
					},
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
				{ name: "event", records: provenanceRecords(), event: provenanceEvent("foreign-key") },
				{
					name: "undeclared event key",
					records: provenanceRecords(),
					event: provenanceEvent("undeclared-key"),
				},
				{
					event: provenanceEvent(),
					name: "calendar source with a foreign owner",
					records: provenanceRecords({ calendarSourceKey: "foreign-key" }),
				},
				{
					event: provenanceEvent(),
					name: "calendar source with an unmapped key",
					records: provenanceRecords({ calendarSourceKey: "unmapped-key" }),
				},
				{
					event: provenanceEvent(),
					name: "publication of a foreign-owned plugin view",
					records: provenanceRecords({
						publication: {
							kind: "saved-view",
							reference: { kind: "plugin", slug: "owner-view", pluginId: "foreign-key" },
						},
					}),
				},
				{
					event: provenanceEvent(),
					name: "publication of an unavailable kernel view",
					records: provenanceRecords({
						publication: { kind: "saved-view", reference: { kind: "kernel", slug: "owner-view" } },
					}),
				},
			] as const;
			for (const testCase of cases) {
				const error = yield* preflightProvenance(
					testCase.records,
					{ count: 1, sha256: "", read: () => Stream.make(testCase.event) },
					pluginIds,
					"definitions" in testCase ? testCase.definitions : provenanceDefinitions,
					[],
				).pipe(Effect.flip);
				expect(error.message, testCase.name).toMatch(
					/wrong plugin owner|unmapped plugin key|unavailable/,
				);
			}
			yield* preflightProvenance(
				provenanceRecords({ calendarSourceKey: "owner-key" }),
				{ count: 1, sha256: "", read: () => Stream.make(provenanceEvent()) },
				pluginIds,
				provenanceDefinitions,
				[],
			);
			for (const publication of [
				{
					kind: "saved-view",
					reference: { kind: "plugin", slug: "owner-view", pluginId: "owner-key" },
				},
				{ kind: "collection", collectionId: "archived-collection" },
			] as const) {
				yield* preflightProvenance(
					provenanceRecords({ publication }),
					{ count: 1, sha256: "", read: () => Stream.make(provenanceEvent()) },
					pluginIds,
					provenanceDefinitions,
					[],
					new Map([
						[
							"archived-collection",
							{
								id: "archived-collection",
								entitySchemaPluginKey: null,
								entitySchemaSlug: "collection",
							},
						],
					]),
				);
			}
		}),
	testTimeout,
);

it("does not apply archived translations to an existing global entity", () => {
	const translations = [
		{
			language: "en",
			properties: null,
			populatedAt: null,
			name: "Archived overwrite",
			createdAt: "2026-08-23T12:00:00.000Z",
			updatedAt: "2026-08-23T12:00:00.000Z",
		},
	];
	expect(selectTranslationsForRestore(false, translations)).toEqual([]);
	expect(selectTranslationsForRestore(true, translations)).toBe(translations);
});

it.effect(
	"rejects user entities with system-provider provenance during preflight",
	() =>
		Effect.gen(function* () {
			const source = revisionPackage("shared", "v1", "bottle");
			const packageId = source.manifest.metadata.packageId;
			const key = pluginPackageKey({ packageId, scope: "system" });
			const entity = provenanceRecords().entities[0];
			assert(entity);
			const records: ArchiveRecords = {
				...provenanceRecords(),
				savedViews: [],
				relationships: [],
				entityDependencies: [],
				notificationSubscriptions: [],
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
				preflightProvenance(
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

it.effect(
	"rejects private-owned global snapshots during preflight",
	() =>
		Effect.gen(function* () {
			const packageValue = revisionPackage("whiskey", "v1", "bottle");
			const packageId = packageValue.manifest.metadata.packageId;
			const key = pluginPackageKey({ packageId, scope: "user" });
			const dependency = provenanceRecords().entityDependencies[0];
			assert(dependency);
			const records: ArchiveRecords = {
				...provenanceRecords(),
				entities: [],
				savedViews: [],
				relationships: [],
				notificationSubscriptions: [],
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
			const error = yield* preflightProvenance(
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
>()(
	"@ryot-io/kernel-backend/modules/backups/restore/writer.integration.test/FakeRestorePersistence",
) {}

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
			reminders: [],
			foldValues: [],
			savedViews: [],
			integrations: [],
			publications: [],
			installations: [],
			relationships: [],
			privatePlugins: [],
			entityDependencies: [],
			calendarSourceOverrides: [],
			notificationSubscriptions: [],
			profile: {
				image: null,
				name: "User",
				pluginPublisher,
				preferences: {
					weekStart: null,
					interfaceLocale: null,
					contentLanguage: null,
					reportingTimeZone: UTC,
					ratingScale: "hundred",
					disableIntegrations: false,
				},
			},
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

const restoreWriterLayer = (options: { readonly duplicateEvents?: boolean } = {}) =>
	Layer.provideMerge(
		Layer.effect(BackupRestoreWriter, BackupRestoreWriter.make).pipe(
			Layer.provide(Layer.mock(ApplicationsRepository, { defaultFor: () => Effect.succeed(null) })),
			Layer.provideMerge(
				Layer.mergeAll(
					fakeDatabaseSession({}),
					memoryStagingLayer,
					Layer.mock(PluginRepository, {
						listPrivateForUser: () => Effect.succeed([]),
						listActiveSystemPlugins: () => Effect.succeed([]),
						listPortablePluginMetadata: () => Effect.succeed([]),
						listSystemPublishers: () => Effect.succeed(["shipped"]),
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
					Layer.mock(TranslationsRepository, { insertMany: () => Effect.void }),
					Layer.mock(RelationshipsRepository, { insertMany: () => Effect.succeed([]) }),
					Layer.mock(FoldMarks, {}),
					Layer.mock(RemindersRepository, {}),
					Layer.mock(AssistantRepository, {}),
					Layer.mock(SavedViewsRepository, {}),
					Layer.mock(AutomationsRepository, {}),
					Layer.mock(IntegrationsRepository, {}),
					Layer.mock(PublicationsRepository, {}),
					Layer.mock(ClientArtifactsRepository, {}),
					Layer.mock(CalendarSourcesRepository, {}),
					Layer.mock(AssistantProviderRepository, {}),
					Layer.mock(PluginInstallationRepository, {}),
				),
			),
		),
		BunCrypto.layerSecureRandom,
	);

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
	"maps bootstrap entities by schema and plugin ownership",
	() =>
		Effect.gen(function* () {
			expect(
				yield* resolveBootstrapEntityMappings(
					[
						bootstrapEntity("archived-bootstrap"),
						bootstrapEntity("unrelated-bootstrap", {
							properties: {},
							name: "Another entity",
							entitySchemaPluginKey: null,
							entitySchemaSlug: "another-schema",
						}),
					],
					[targetBootstrapEntity("target-bootstrap", "target-plugin-id")],
					new Map([["plugin-key", "target-plugin-id"]]),
				),
			).toEqual<unknown>(new Map([["archived-bootstrap", "target-bootstrap"]]));
		}),
	testTimeout,
);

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

it.effect(
	"restores unmatched archived bootstrap entities",
	() =>
		resolveBootstrapEntityMappings(
			[bootstrapEntity("archived")],
			[],
			new Map([["plugin-key", "plugin-id"]]),
		).pipe(Effect.map((mappings) => expect(mappings).toEqual(new Map()))),
	testTimeout,
);

it.effect(
	"rejects ambiguous bootstrap identities",
	() =>
		resolveBootstrapEntityMappings(
			[bootstrapEntity("archived")],
			[targetBootstrapEntity("first", "plugin-id"), targetBootstrapEntity("second", "plugin-id")],
			new Map([["plugin-key", "plugin-id"]]),
		).pipe(
			Effect.flip,
			Effect.tap((error) => Effect.sync(() => expect(error.message).toContain("ambiguous"))),
		),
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
		"restores an archived entity without origin metadata",
		() =>
			Effect.gen(function* () {
				yield* restoreArchivedEvents([]);
				const [restored] = yield* (yield* FakeRestorePersistence).restoredEntities;
				expect(restored?.id).not.toBe("archived-bootstrap");
				expect(restored).not.toHaveProperty("origin");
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
				const timestamp = DateTime.toDate(DateTime.makeUnsafe("2026-08-23T12:00:00.000Z"));
				expect(event).toEqual<unknown>({
					references: [],
					userId: "user-id",
					id: anyOf(String),
					entityId: entity.id,
					createdAt: timestamp,
					updatedAt: timestamp,
					occurredAt: timestamp,
					orderKey: "source-event",
					eventSchemaSlug: "review",
					eventSchemaPluginId: null,
					orderCreatedAt: timestamp,
					sessionEntityId: entity.id,
					properties: {
						calendarDate: "2026-02-03",
						sourceRun: "source-run-untouched",
						basis: { total: 12.5, unit: "units" },
						groups: [
							{ note: "archived-bootstrap", entityIds: [entity.id, entity.id] },
							{ note: "empty", entityIds: [] },
						],
					},
				});
				expect(event?.id).not.toBe("source-event");
				expect(entity.id).not.toBe("archived-bootstrap");
			}),
		testTimeout,
	);
});

layer(restoreWriterLayer())((test) => {
	test.effect(
		"remaps event references to restored events and drops references to absent events",
		() =>
			Effect.gen(function* () {
				yield* restoreArchivedEvents(
					[
						{ ...archivedEvent("note-kept"), properties: { about: "occurrence" } },
						archivedEvent("occurrence"),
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

layer(restoreWriterLayer())((test) => {
	test.effect(
		"restores archived events in bounded batches",
		() =>
			Effect.gen(function* () {
				const events = Array.from({ length: RESTORE_EVENT_BATCH_SIZE + 3 }, (_, index) =>
					archivedEvent(`event-${index.toString().padStart(5, "0")}`),
				);
				yield* restoreArchivedEvents(events);
				const batchSizes = yield* (yield* FakeRestorePersistence).eventBatchSizes;
				expect(batchSizes.reduce((total, size) => total + size, 0)).toBe(events.length);
				expect(batchSizes.every((size) => size <= RESTORE_EVENT_BATCH_SIZE)).toBe(true);
			}),
		testTimeout,
	);
});

layer(restoreWriterLayer({ duplicateEvents: true }))((test) => {
	test.effect(
		"reports a duplicate archived event id when its insert is skipped",
		() =>
			Effect.gen(function* () {
				const error = yield* restoreArchivedEvents([archivedEvent("event-1")]).pipe(Effect.flip);
				expect(error).toMatchObject({
					path: "events.ndjson",
					_tag: "BackupArchiveError",
					reason: "duplicate_record_id",
				});
			}),
		testTimeout,
	);
});

describe("account backup restore in PostgreSQL", () => {
	const archivedTimestamp = new Date("2026-09-16T00:00:00.000Z");

	layer(
		Layer.merge(AuthRepository.layer, SavedViewsRepository.layer).pipe(
			Layer.provideMerge(revisionDatabaseLayer),
		),
	)((test) => {
		test.effect(
			"rolls back historical profile and saved-view writes together",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const auth = yield* AuthRepository;
					const savedViews = yield* SavedViewsRepository;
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
								expect(
									yield* savedViews.insertMany([
										{
											userId,
											sort: null,
											filter: null,
											icon: "view",
											settings: {},
											sortOrder: 0,
											arguments: {},
											isHidden: false,
											dataSources: null,
											id: "archived-view",
											slug: "archived-view",
											name: "Archived view",
											createdAt: archivedTimestamp,
											updatedAt: archivedTimestamp,
											renderer: { kind: "kernel", name: "entity-browser" },
										},
									]),
								).toHaveLength(1);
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
					const views = yield* session.run((db) =>
						db.select().from(tables.savedView).where(eq(tables.savedView.id, "archived-view")),
					);
					expect(views).toEqual([]);
				}),
			testTimeout,
		);
	});

	const restoreDependencies = Layer.mergeAll(
		AuthRepository.layer,
		EventsRepository.layer,
		EntitiesRepository.layer,
		PluginRepository.layer,
		SavedViewsRepository.layer,
		IntegrationsRepository.layer,
		AutomationsRepository.layer,
		TranslationsRepository.layer,
		RelationshipsRepository.layer,
		PluginInstallationRepository.layer,
		BackupStaging.layer,
		FoldMarks.layer,
		RemindersRepository.layer,
		AssistantRepository.layer,
		PublicationsRepository.layer,
		ClientArtifactsRepository.layer,
		CalendarSourcesRepository.layer,
		AssistantProviderRepository.layer,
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
						savedViews: [],
						integrations: [],
						publications: [],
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
								homeSavedView: null,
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
						...provenanceRecords(),
						entities: [],
						savedViews: [],
						relationships: [],
						notificationSubscriptions: [],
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
					yield* writer.preflight(records, events, mapped, definitions, required);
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
	for (const mode of [
		"retained-quarantine",
		"partial-quarantine",
		"destination-conflict",
	] as const) {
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
						const savedViews = yield* SavedViewsRepository;
						const integrations = yield* IntegrationsRepository;
						const publications = yield* PublicationsRepository;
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
							const manifest: PluginManifest = {
								...base.manifest,
								metadata: { ...base.manifest.metadata, name: { key: "test.whiskey" } },
								integrationProviders: [
									{
										lot: "push",
										slug: "import",
										name: { key: "test.import" },
										description: { key: "test.owned-integration" },
										settingsSchema: {
											fields: {
												note: {
													type: "string",
													description: "Opaque note",
													label: { key: "test.note" },
												},
											},
										},
									},
								],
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
							const entityTable = table("entity", "bottles");
							const sourceProperty = {
								type: "string",
								label: "Source",
								description: "Saved source",
								reference: { kind: "entity-source" },
							} as const;
							const savedParameters = parameters({
								fields: {
									customSource: sourceProperty,
									opaque: {
										label: "Text",
										type: "string",
										defaultValue: sourceId,
										description: "Ordinary text",
									},
									entity: {
										type: "string",
										label: "Entity",
										defaultValue: entityId,
										description: "Selected entity",
										reference: { kind: "entity-id" },
									},
									source: {
										...sourceProperty,
										defaultValue: encodeEntitySourceReference({
											kind: "saved-view",
											reference: {
												kind: "plugin",
												slug: "all-bottles",
												pluginId: PluginId.make(sourceId),
											},
										}),
									},
								},
							});
							const dataSources = {
								parameters: savedParameters.schema,
								...document({
									records: rows(entityTable, {
										fields: [
											field("id", column(entityTable, "id")),
											field(
												"owner",
												pluginId({ kind: "local", pluginId: PluginId.make(sourceId) }),
											),
											field("literal", literal(sourceId)),
										],
									}),
								}),
							};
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
									yield* savedViews.upsertOverride({
										userId: sourceUser,
										pluginId: sourceId,
										slug: "all-bottles",
										isHidden: label === "A",
										sortOrder: label === "A" ? 4 : 8,
									});
									if (label === "A") {
										yield* calendarSources.upsertOverride(
											{ userId: sourceUser, pluginId: sourceId, slug: "bottle-dates" },
											true,
										);
										yield* publications.insertMany([
											{
												icon: "share",
												description: null,
												userId: sourceUser,
												showOwnerName: false,
												createdAt: fixedDate,
												title: "Plugin publication",
												definition: publicationDefinition({
													kind: "saved-view",
													reference: {
														kind: "plugin",
														slug: "all-bottles",
														pluginId: PluginId.make(sourceId),
													},
												}),
											},
										]);
									}
									let firstViewId: string | undefined;
									for (const suffix of ["", "-extra", "-unassociated"]) {
										const pluginInstallationId =
											suffix === "-unassociated" ? null : installation.id;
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
												lot: pluginInstallationId === null ? "sink" : "push",
												provider: pluginInstallationId === null ? dataJsonSource : "import",
												providerSpecifics: pluginInstallationId === null ? {} : { note: sourceId },
												webhookToken:
													pluginInstallationId === null
														? IntegrationWebhookToken.make(yield* randomUuid)
														: null,
											},
										]);
										const [view] = yield* savedViews.insertMany([
											{
												sort: null,
												name: label,
												icon: "box",
												dataSources,
												filter: null,
												sortOrder: 0,
												isHidden: false,
												userId: sourceUser,
												pluginInstallationId,
												createdAt: fixedDate,
												updatedAt: fixedDate,
												id: yield* randomUuid,
												slug: `bottles-${label.toLowerCase()}${suffix}`,
												renderer: { kind: "kernel", name: "results-table" },
												settings: {
													pageSize: 50,
													entityLink: null,
													rowKeyFields: ["id"],
													sourceName: "records",
													columns: [{ field: "owner", label: "Owner", displayKind: "text" }],
												},
												arguments:
													firstViewId === undefined
														? {}
														: {
																customSource: encodeEntitySourceReference({
																	kind: "saved-view",
																	reference: {
																		kind: "custom",
																		savedViewId: SavedViewId.make(firstViewId),
																	},
																}),
															},
											},
										]);
										assert(view);
										firstViewId ??= view.id;
										if (suffix === "" && label === "B") {
											yield* publications.insertMany([
												{
													icon: "share",
													userId: sourceUser,
													showOwnerName: true,
													createdAt: fixedDate,
													title: "Custom publication",
													description: "Bottles worth sharing",
													definition: publicationDefinition({
														kind: "saved-view",
														reference: { kind: "custom", savedViewId: SavedViewId.make(view.id) },
													}),
												},
											]);
										}
										if (suffix === "") {
											yield* installations.setHomeSavedView(sourceUser, installation.id, {
												kind: "custom",
												savedViewId: SavedViewId.make(view.id),
											});
										}
									}
								}),
							);
							sources.push({ sourceId, entityId, packageValue });
						}
						const applications = yield* ApplicationsRepository.make;
						yield* applications.saveRule({
							id: "check",
							userId: sourceUser,
							nextCheck: DateTime.toDateUtc(DateTime.makeUnsafe("2030-01-01T00:00:00.000Z")),
							record: {
								target: 1,
								id: "check",
								revision: 4,
								total: null,
								outcome: null,
								name: "Review",
								channelId: null,
								state: "active",
								checkedAt: null,
								kind: "reminder",
								comparison: "below",
								recipient: "Personal",
								questionName: "Entries",
								message: "Check history",
								dueAt: "2030-01-01T00:00:00.000Z",
								question: { group: "entry", source: "t:example" },
							},
						});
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
							home: [placement],
							userId: sourceUser,
							previousSelection: [],
							previousHome: [placement],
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
							id: "alternate",
							isDefault: false,
							userId: sourceUser,
							selection: ["p:" + originalInstallation.id],
							settings: {
								rule: null,
								theme: "dark",
								readOnly: true,
								start: "session",
								name: "Workspace",
							},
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
						expect(exported.records.privatePlugins).toHaveLength(2);
						expect(
							exported.records.installations.find(({ sortOrder }) => sortOrder === 1)
								?.isInitialized,
						).toBe(mode !== "partial-quarantine");
						expect(new Set(exported.records.privatePlugins.map(({ key }) => key)).size).toBe(2);
						const firstSource = sources[0];
						assert(firstSource);
						const firstKey = pluginPackageKey({
							scope: "user",
							packageId: firstSource.packageValue.manifest.metadata.packageId,
						});
						expect(exportedRecords.calendarSourceOverrides).toEqual([
							{ isHidden: true, pluginKey: firstKey, slug: "bottle-dates" },
						]);
						const [sourceCustomView] = yield* session.run((db) =>
							db
								.select({ id: tables.savedView.id })
								.from(tables.savedView)
								.where(
									and(
										eq(tables.savedView.userId, sourceUser),
										eq(tables.savedView.slug, "bottles-b"),
									),
								),
						);
						assert(sourceCustomView);
						expect(
							exportedRecords.publications.map(({ title, definition }) => ({ title, definition })),
						).toEqual<unknown>(
							arrayContaining([
								{
									title: "Plugin publication",
									definition: publicationDefinition({
										kind: "saved-view",
										reference: { kind: "plugin", pluginId: firstKey, slug: "all-bottles" },
									}),
								},
								{
									title: "Custom publication",
									definition: publicationDefinition({
										kind: "saved-view",
										reference: { kind: "custom", savedViewId: sourceCustomView.id },
									}),
								},
							]),
						);
						expect(exportedRecords.publications).toHaveLength(2);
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
						const first = sources[0];
						assert(first);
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
						const writer = yield* BackupRestoreWriter;
						const prepared = yield* pluginRestore.prepare(validated.records.privatePlugins);
						const { ids, definitions: restoredDefinitions } = yield* session.transaction(
							Effect.gen(function* () {
								const persistedIds = yield* pluginRestore.persist(destinationUser, prepared);
								const definitions = yield* pluginRestore.buildDefinitions(prepared, persistedIds);
								yield* writer.preflight(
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
						);
						const [restoredRule] = yield* applications.rules(destinationUser);
						expect(restoredRule?.record).toMatchObject({
							revision: 1,
							name: "Review",
							channelId: null,
							state: "uncertain",
						});
						expect(
							(yield* applications.dueRules(
								DateTime.toDateUtc(DateTime.makeUnsafe("2031-01-01T00:00:00.000Z")),
							)).some((row) => row.userId === destinationUser),
						).toBe(false);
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
						expect(restoredHome.previousHome).toEqual([shortcut]);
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
								expect(restoredHome.previousSelection).toEqual([]);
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
						expect(restoredCalendarOverrides[0]?.pluginId).not.toBe(firstSource.sourceId);
						const [restoredCustomView] = yield* session.run((db) =>
							db
								.select({ id: tables.savedView.id })
								.from(tables.savedView)
								.where(
									and(
										eq(tables.savedView.userId, destinationUser),
										eq(tables.savedView.slug, "bottles-b"),
									),
								),
						);
						assert(restoredCustomView);
						const restoredPublications = yield* session.run((db) =>
							db
								.select({
									title: tables.publication.title,
									revision: tables.publication.revision,
									revokedAt: tables.publication.revokedAt,
									definition: tables.publication.definition,
								})
								.from(tables.publication)
								.where(eq(tables.publication.userId, destinationUser)),
						);
						expect(restoredPublications).toEqual<unknown>(
							arrayContaining([
								{
									revision: 1,
									revokedAt: null,
									title: "Plugin publication",
									definition: publicationDefinition({
										kind: "saved-view",
										reference: { kind: "plugin", slug: "all-bottles", pluginId: ids.get(firstKey) },
									}),
								},
								{
									revision: 1,
									revokedAt: null,
									title: "Custom publication",
									definition: publicationDefinition({
										kind: "saved-view",
										reference: { kind: "custom", savedViewId: restoredCustomView.id },
									}),
								},
							]),
						);
						expect(restoredPublications).toHaveLength(2);
						const restoredEntities = yield* (yield* EntitiesRepository).listUserEntitiesForBackup(
							destinationUser,
						);
						expect(restoredEntities).toHaveLength(2);
						for (const row of restoredEntities) {
							expect([...ids.values()]).toContain<unknown>(row.entitySchemaPluginId);
							expect(row.provider?.pluginId).toBe<unknown>(row.entitySchemaPluginId);
							expect(sources.map(({ entityId }) => entityId)).not.toContain(row.id);
						}
						const restoredViews = yield* (yield* SavedViewsRepository).listForBackup(
							destinationUser,
						);
						expect(restoredViews.filter((view) => !view.isBuiltin)).toHaveLength(6);
						for (const view of restoredViews) {
							if (!view.isBuiltin) {
								const viewName = view.name;
								assert(typeof viewName === "string");
								const index = viewName === "A" ? 0 : 1;
								const source = sources[index];
								assert(source);
								const destinationId = ids.get(
									pluginPackageKey({
										scope: "user",
										packageId: source.packageValue.manifest.metadata.packageId,
									}),
								);

								const selectedEntity = restoredEntities.find((entity) => entity.name === viewName);
								assert(selectedEntity && destinationId);
								const firstView = restoredViews.find(
									(candidate) => candidate.slug === `bottles-${viewName.toLowerCase()}`,
								);
								assert(firstView);
								expect(view.arguments).toEqual({
									opaque: source.sourceId,
									entity: selectedEntity.id,
									source: encodeEntitySourceReference({
										kind: "saved-view",
										reference: {
											kind: "plugin",
											slug: "all-bottles",
											pluginId: PluginId.make(destinationId),
										},
									}),
									...(view.id === firstView.id
										? {}
										: {
												customSource: encodeEntitySourceReference({
													kind: "saved-view",
													reference: {
														kind: "custom",
														savedViewId: SavedViewId.make(firstView.id),
													},
												}),
											}),
								});
								assert(view.dataSources?.queries["count"] && view.dataSources.queries["ids"]);
								expect(view.dataSources.queries["records"]?.output).toMatchObject({
									fields: [
										{},
										{ expr: { reference: { kind: "local", pluginId: destinationId } } },
										{ expr: { value: source.sourceId } },
									],
								});
								const installation = yield* installations.findByUserAndPlugin(
									destinationUser,
									destinationId,
								);
								expect(view.pluginInstallationId).toBe<unknown>(
									view.slug.endsWith("-unassociated") ? null : installation?.id,
								);
								if (!view.slug.endsWith("-extra") && !view.slug.endsWith("-unassociated")) {
									expect(installation?.homeSavedView).toEqual({
										kind: "custom",
										savedViewId: view.id,
									});
								}
							}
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
						expect(
							reexportedRecords.savedViews.filter((view) => view.kind === "builtin-override"),
						).toHaveLength(2);
						for (const view of reexportedRecords.savedViews) {
							if (view.kind === "builtin-override") {
								const source = sources[view.sortOrder === 4 ? 0 : 1];
								assert(source);
								const targetId = ids.get(
									pluginPackageKey({
										scope: "user",
										packageId: source.packageValue.manifest.metadata.packageId,
									}),
								);
								const definitions = yield* pluginRestore.buildDefinitions(prepared, ids);
								const definition =
									definitions.savedViews[
										definitionKey("saved-view", definitionOwner(targetId ?? null), "all-bottles")
									];
								expect(definition?.dataSources?.queries["records"]?.output).toMatchObject({
									fields: [{}, { expr: { reference: { kind: "local", pluginId: targetId } } }],
								});
								expect(view.pluginKey).toBe(
									pluginPackageKey({
										scope: "user",
										packageId: source.packageValue.manifest.metadata.packageId,
									}),
								);
							}
						}
						expect(reexportedRecords.calendarSourceOverrides).toEqual(
							exportedRecords.calendarSourceOverrides,
						);
						expect(
							reexportedRecords.publications.find(({ title }) => title === "Plugin publication")
								?.definition,
						).toEqual(
							exportedRecords.publications.find(({ title }) => title === "Plugin publication")
								?.definition,
						);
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
							expect(original.orderCreatedAt).not.toBe(original.createdAt);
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
const assetRestoreLayer = (assetOwnerUserId: string) =>
	Layer.provideMerge(
		Layer.effect(BackupRestoreWriter, BackupRestoreWriter.make).pipe(
			Layer.provide(Layer.mock(ApplicationsRepository, { defaultFor: () => Effect.succeed(null) })),
			Layer.provideMerge(
				Layer.mergeAll(
					fakeDatabaseSession({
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
													ownerUserId: assetOwnerUserId,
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
						listActiveSystemPlugins: () => Effect.succeed([assetSystemPlugin]),
					}),
					Layer.mock(EntitiesRepository, {
						findUserEntitiesWithoutProvenance: () => Effect.succeed(new Map()),
						replaceGlobalEntity: () => Effect.succeed({ contentGeneration: 1 }),
						insertMany: (inserted) => Effect.succeed(inserted.map(() => listedEntity)),
						reserveGlobalEntity: (input) => Effect.succeed({ id: input.id, inserted: true }),
					}),
					Layer.mock(EventsRepository, {
						insertReferences: () => Effect.void,
						insertMany: (batch) => Effect.succeed([...batch]),
					}),
					Layer.mock(TranslationsRepository, {
						insertMany: (translations) =>
							translations.length === 0
								? Effect.void
								: Effect.die("A rejected translation must not be restored"),
					}),
					Layer.mock(SavedViewsRepository, {
						insertMany: () => Effect.die("A rejected saved view must not be restored"),
					}),
					Layer.mock(AuthRepository, { setPortableProfile: () => Effect.succeed(true) }),
					Layer.mock(RelationshipsRepository, { insertMany: () => Effect.succeed([]) }),
					Layer.mock(FoldMarks, {}),
					Layer.mock(RemindersRepository, {}),
					Layer.mock(AssistantRepository, {}),
					Layer.mock(AutomationsRepository, {}),
					Layer.mock(IntegrationsRepository, {}),
					Layer.mock(PublicationsRepository, {}),
					Layer.mock(ClientArtifactsRepository, {}),
					Layer.mock(CalendarSourcesRepository, {}),
					Layer.mock(AssistantProviderRepository, {}),
					Layer.mock(PluginInstallationRepository, {}),
				),
			),
		),
		BunCrypto.layerSecureRandom,
	);
const assetRecords = (overrides: Partial<ArchiveRecords>): ArchiveRecords => ({
	entities: [],
	reminders: [],
	foldValues: [],
	savedViews: [],
	integrations: [],
	publications: [],
	installations: [],
	relationships: [],
	privatePlugins: [],
	entityDependencies: [],
	calendarSourceOverrides: [],
	notificationSubscriptions: [],
	profile: {
		image: null,
		name: "User",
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
	...overrides,
});
const assetDependency = (
	properties: ArchiveEntitySnapshot["properties"],
	translations: ArchiveEntitySnapshot["translations"] = [],
): ArchiveEntitySnapshot => ({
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

layer(assetRestoreLayer("user-id"))((test) => {
	test.effect(
		"rejects a restored global dependency that carries a managed asset",
		() =>
			Effect.gen(function* () {
				assertExitFails(
					yield* restoreAssetRecords(
						assetRecords({
							entityDependencies: [assetDependency({ title: "Shared", image: archivedAsset })],
						}),
					),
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
					yield* restoreAssetRecords(
						assetRecords({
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
					),
					assetForbidden,
				);
			}),
		testTimeout,
	);
});

layer(assetRestoreLayer("user-id"))((test) => {
	test.effect(
		"rejects a restored custom view rendered by the kernel calendar",
		() =>
			Effect.gen(function* () {
				assertExitFails(
					yield* restoreAssetRecords(
						assetRecords({
							savedViews: [
								{
									sortOrder: 0,
									settings: {},
									arguments: {},
									kind: "custom",
									isHidden: false,
									pluginKey: null,
									icon: "calendar",
									isBuiltin: false,
									dataSources: null,
									id: "calendar-copy",
									name: "Calendar copy",
									slug: "calendar-copy",
									createdAt: "2026-08-23T12:00:00.000Z",
									updatedAt: "2026-08-23T12:00:00.000Z",
									renderer: { kind: "kernel", name: "calendar" },
								},
							],
						}),
					),
					archiveError("invalid_entry", "Backup saved view definition is invalid"),
				);
			}),
		testTimeout,
	);
});

layer(assetRestoreLayer("foreign-owner"))((test) => {
	test.effect(
		"rejects a restored saved view whose settings reference a foreign asset",
		() =>
			Effect.gen(function* () {
				assertExitFails(
					yield* restoreAssetRecords(
						assetRecords({
							savedViews: [
								{
									icon: "box",
									sortOrder: 0,
									arguments: {},
									kind: "custom",
									isHidden: false,
									pluginKey: null,
									isBuiltin: false,
									id: "asset-view",
									dataSources: null,
									slug: "asset-view",
									name: "Asset view",
									settings: { image: archivedAsset },
									createdAt: "2026-08-23T12:00:00.000Z",
									updatedAt: "2026-08-23T12:00:00.000Z",
									renderer: { kind: "plugin", exportName: "summary", pluginKey: assetPluginKey },
								},
							],
						}),
					),
					assetForbidden,
				);
			}),
		testTimeout,
	);
});
