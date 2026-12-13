import type { AssetLocator, ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import {
	builtinSavedViewId,
	definitionKey,
	definitionOwner,
	pluginPackageKey,
	type SavedViewReference,
	savedViewReferenceKey,
} from "@ryot-io/contract/modules/plugins/references";
import type { PublicationDefinition } from "@ryot-io/contract/modules/publications/schemas";
import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { RyotQLResponse } from "@ryot-io/contract/modules/ryotql/language";
import {
	type BackupRunId,
	EntityId,
	EventId,
	PluginId,
	PluginPackageId,
	type PublicationId,
	type UserId,
} from "@ryot-io/contract/schema/brands";
import { isJsonObject, JsonValue } from "@ryot-io/contract/schema/json";
import type {
	AppPropertyDefinition,
	PropertySchema,
} from "@ryot-io/contract/schema/property-schema";
import { parsePropertyValues } from "@ryot-io/contract/schema/property-values";
import { buildDefinitionSnapshot, type DefinitionSnapshot } from "@ryot-io/definitions/snapshot";
import { mergeManifestDefinitions } from "@ryot-io/definitions/source";
import { pluginSourceHash } from "@ryot-io/plugin-archive/source";
import { type ClientArtifact, PluginClientArtifact } from "@ryot-io/plugin-client-contract";
import { utf8ByteLength } from "@ryot-io/ts-utils/bytes";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { Context, Effect, FileSystem, Layer, Schema, Stream } from "effect";

import {
	collectManagedAssetLocatorsInto,
	managedAssetLocatorKey,
	sortedManagedAssetLocators,
} from "#lib/domain/managed-asset-locators";
import { AuthRepository } from "#modules/accounts/auth/repository";
import { ApplicationsRepository } from "#modules/applications/repository";
import { photoIds } from "#modules/applications/tracker-values";
import { managedAssetLocators } from "#modules/assets/storage/locators";
import { ManagedAssetsService } from "#modules/assets/storage/managed-assets";
import { AutomationsRepository } from "#modules/automations/repository";
import {
	collectEmbeddedEntityIds,
	type DataReferenceError,
	rewriteManagedAssetLocators,
} from "#modules/data-records/references";
import { DefinitionRepository } from "#modules/definitions/repository";
import { EntitiesRepository, type PortableEntityRecord } from "#modules/entities/repository";
import { type BackupExcludedEventSchema, EventsRepository } from "#modules/events/repository";
import { IntegrationsRepository } from "#modules/integrations/repository";
import { resolveIntegrationSettingsSchema } from "#modules/integrations/settings-schema";
import { ClientArtifactsRepository } from "#modules/pages/bundles/repository";
import { clientPageArtifactHashes } from "#modules/pages/preparation/composition";
import { concretePluginConfigSecretPaths } from "#modules/plugins/configuration/redaction";
import { PluginInstallationRepository } from "#modules/plugins/installations/repository";
import { PluginRepository } from "#modules/plugins/packages/repository";
import { publishedPluginDocument } from "#modules/publications/query-document";
import { RelationshipsRepository } from "#modules/relationships/repository";
import { SavedViewsRepository } from "#modules/saved-views/repository";

import { ARCHIVE_LIMITS } from "../archive/archive";
import { archiveEntryTooLarge, archiveError, BackupArchiveError } from "../archive/error";
import {
	archiveDisplayText,
	collectReferencedPluginKeys,
	escapePointer,
	exportQueryPluginReferences,
	exportRendererSettings,
	exportSavedArguments,
	redactSchemaSecrets,
	rewriteAssetLocatorForArchive,
} from "../archive/references";
import type {
	ArchiveBlobManifest,
	ArchiveCalendarSourceOverride,
	ArchiveEntityDependency,
	ArchiveEvent,
	ArchiveInstallation,
	ArchiveIntegration,
	ArchiveNotificationSubscription,
	ArchivePluginDraft,
	ArchivePublication,
	ArchiveRecords,
	ArchiveRelationship,
	ArchiveReminder,
	ArchiveSavedView,
	ArchiveUserEntity,
} from "../archive/schemas";
import {
	ARCHIVE_CODECS,
	ARCHIVE_SECTION_PATHS,
	archivePluginDefinitionContract,
	decodeArchiveJsonObject,
	recordedPrivatePlugin,
} from "../archive/schemas";
import type {
	ArchiveMetadata,
	ArchiveSectionInput,
	StreamedSectionPath,
} from "../archive/sections";
import { encodeArchiveJsonLine, encodeNdjson, IncrementalSha256 } from "../archive/streaming";
import { ArchiveAssistantRecord } from "../assistant";
import { isDefaultSystemInstallation } from "../installation-state";
import {
	describeClientArtifact,
	kernelPublicationDocument,
	publicationArguments,
	rewritePublicationAssets,
} from "../publications";
import { savedArgumentSources } from "../saved-arguments";
import { BackupStaging } from "../staging";
import { BackupExportRepository, type BackupPropertyReferenceDeclaration } from "./repository";

type ExportCursors = {
	views: string | undefined;
	entities: string | undefined;
	reminders: string | undefined;
	dependencies: string | undefined;
	integrations: string | undefined;
	relationships: string | undefined;
	subscriptions: string | undefined;
	publications: undefined | PublicationId;
	calendar: undefined | { slug: string; pluginId: string };
	foldValues: undefined | { entityId: string; pluginId: string };
	viewOverrides: undefined | { slug: string; pluginId: null | string };
};

const emptyCursors = (): ExportCursors => ({
	views: undefined,
	entities: undefined,
	calendar: undefined,
	reminders: undefined,
	foldValues: undefined,
	dependencies: undefined,
	integrations: undefined,
	publications: undefined,
	relationships: undefined,
	subscriptions: undefined,
	viewOverrides: undefined,
});
const pluginRecordLimit = ARCHIVE_LIMITS.maxPluginRecords;
const exportPageSize = 8;

type BackupPropertyRecord = {
	readonly properties: Record<string, unknown>;
	readonly propertiesSchema: PropertySchema<unknown>;
};

const archiveReferenceError = (error: DataReferenceError) =>
	archiveError(error.code, error.message);

const propertyEntityReferencePaths = (
	property: AppPropertyDefinition<unknown>,
	path: string,
): Array<string> => {
	if (property.secret === true) {
		return [];
	}
	if (property.type === "string" && property.reference?.kind === "entity-id") {
		return [path];
	}
	if (property.type === "object") {
		return Object.entries(property.properties).flatMap(([field, child]) =>
			propertyEntityReferencePaths(child, `${path}.${JSON.stringify(field)}`),
		);
	}
	if (property.type === "array") {
		return propertyEntityReferencePaths(property.items, `${path}[*]`);
	}
	return [];
};

export const spooledArchiveSections = (
	fs: FileSystem.FileSystem,
	sections: ReadonlyArray<{ readonly filePath: string } & Omit<ArchiveSectionInput, "chunks">>,
): ReadonlyArray<ArchiveSectionInput> =>
	sections.map((section) => ({
		path: section.path,
		count: section.count,
		bytes: section.bytes,
		sha256: section.sha256,
		chunks: Stream.toAsyncIterable(fs.stream(section.filePath)),
	}));

export const eventEntityReferencePaths = (propertiesSchema: PropertySchema<unknown>) =>
	Object.entries(propertiesSchema.fields).flatMap(([field, property]) =>
		propertyEntityReferencePaths(property, `lax $.${JSON.stringify(field)}`),
	);

type BackupEventPage = {
	readonly nextAfterId: null | EventId;
	readonly records: ReadonlyArray<ArchiveEvent>;
	readonly schemas: ReadonlyMap<
		string,
		{ readonly slug: string; readonly pluginId: null | string }
	>;
};

const concatEncoded = (chunks: Iterable<Uint8Array>) => {
	const values = [...chunks];
	const output = new Uint8Array(values.reduce((size, chunk) => size + chunk.byteLength, 0));
	let offset = 0;
	for (const chunk of values) {
		output.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return output;
};

const installationLifecycleIntent = (health: string, isHidden: boolean) => {
	if (health === "incompatible") {
		return "incompatible" as const;
	}
	if (health !== "ready") {
		return "needs-configuration" as const;
	}
	return isHidden ? ("hidden" as const) : ("ready" as const);
};

export const requireNotificationMetadataSchema = Effect.fn(function* (
	subscription: ArchiveNotificationSubscription,
	propertiesSchema: undefined | PropertySchema<unknown>,
) {
	if (subscription.metadata !== null && !propertiesSchema) {
		return yield* archiveError(
			"invalid_entry",
			`Backup references unavailable signal schema '${subscription.signalSchemaSlug}'`,
		);
	}
	return propertiesSchema;
});

export const requirePluginKey = Effect.fn("BackupExportSnapshot.requirePluginKey")(function* (
	pluginKeyById: ReadonlyMap<string, string>,
	pluginId: string,
) {
	const key = pluginKeyById.get(pluginId);
	return (
		key ??
		(yield* archiveError("invalid_entry", `Backup references unavailable plugin '${pluginId}'`))
	);
});

const archiveSavedViewReference = Effect.fn("BackupExportSnapshot.archiveSavedViewReference")(
	function* (pluginKeyById: ReadonlyMap<string, string>, reference: SavedViewReference) {
		return reference.kind === "plugin"
			? {
					kind: reference.kind,
					slug: reference.slug,
					pluginKey: yield* requirePluginKey(pluginKeyById, reference.pluginId),
				}
			: reference;
	},
);

export const definitionForPlugin = <
	Definition extends { readonly pluginId?: null | string | undefined },
>(
	definition: undefined | Definition,
	pluginId: null | string | undefined,
	historical?: Definition,
) => {
	if ((definition?.pluginId ?? null) === pluginId) {
		return definition;
	}
	return (historical?.pluginId ?? null) === pluginId ? historical : undefined;
};

const privateDefinitionSnapshot = (plugin: {
	readonly id: string;
	readonly manifest: PluginManifest;
}): DefinitionSnapshot =>
	buildDefinitionSnapshot(
		mergeManifestDefinitions(
			{
				savedViews: [],
				entitySchemas: [],
				signalSchemas: [],
				calendarSources: [],
				relationshipSchemas: [],
			},
			[plugin],
		),
	);

const privateDefinitionSnapshots = (
	plugins: ReadonlyArray<{ readonly id: string; readonly manifest: PluginManifest }>,
) => new Map(plugins.map((plugin) => [plugin.id, privateDefinitionSnapshot(plugin)]));

const definitionLookup =
	<Definition extends { readonly pluginId?: null | string | undefined }>(
		kind: string,
		current: Readonly<Record<string, Definition>>,
		historical: (pluginId: string) => undefined | Readonly<Record<string, Definition>>,
	) =>
	(slug: string, pluginId: null | string | undefined) =>
		definitionForPlugin(
			current[definitionKey(kind, definitionOwner(pluginId ?? null), slug)],
			pluginId,
			pluginId
				? historical(pluginId)?.[definitionKey(kind, definitionOwner(pluginId), slug)]
				: undefined,
		);

const definitionLookups = (
	definitions: DefinitionSnapshot,
	historical: ReadonlyMap<string, DefinitionSnapshot>,
) => ({
	savedView: definitionLookup(
		"saved-view",
		definitions.savedViews,
		(id) => historical.get(id)?.savedViews,
	),
	entitySchema: definitionLookup(
		"entity",
		definitions.entitySchemas,
		(id) => historical.get(id)?.entitySchemas,
	),
	signalSchema: definitionLookup(
		"signal",
		definitions.signalSchemas,
		(id) => historical.get(id)?.signalSchemas,
	),
	calendarSource: definitionLookup(
		"calendar-source",
		definitions.calendarSources,
		(id) => historical.get(id)?.calendarSources,
	),
	relationshipSchema: definitionLookup(
		"relationship",
		definitions.relationshipSchemas,
		(id) => historical.get(id)?.relationshipSchemas,
	),
});

const storedJsonObject = (value: unknown) => decodeArchiveJsonObject(value).pipe(Effect.orDie);

const toArchiveEntity = Effect.fn(function* (
	entity: PortableEntityRecord,
	pluginKeyById: ReadonlyMap<string, string>,
) {
	if (entity.provider && entity.provider.pluginId !== entity.entitySchemaPluginId) {
		return yield* archiveError(
			"invalid_entry",
			"Backup entity provider has the wrong schema owner",
		);
	}
	return {
		id: entity.id,
		name: entity.name,
		externalId: entity.externalId,
		createdAt: entity.createdAt.toISOString(),
		updatedAt: entity.updatedAt.toISOString(),
		entitySchemaSlug: entity.entitySchemaSlug,
		populatedAt: entity.populatedAt?.toISOString() ?? null,
		properties: yield* storedJsonObject(entity.properties),
		entitySchemaPluginKey: entity.entitySchemaPluginId
			? yield* requirePluginKey(pluginKeyById, entity.entitySchemaPluginId)
			: null,
		provider: entity.provider
			? {
					providerSlug: entity.provider.providerSlug,
					pluginKey: yield* requirePluginKey(pluginKeyById, entity.provider.pluginId),
				}
			: null,
	} satisfies ArchiveUserEntity;
});

const dependencyIdentity = Effect.fn(function* (
	entity: PortableEntityRecord,
	pluginKeyById: ReadonlyMap<string, string>,
) {
	if (entity.provider) {
		return {
			kind: "provider",
			providerSlug: entity.provider.providerSlug,
			pluginKey: yield* requirePluginKey(pluginKeyById, entity.provider.pluginId),
		} satisfies ArchiveEntityDependency["identity"];
	}
	if (entity.externalId && entity.entitySchemaPluginId) {
		return {
			kind: "bootstrap",
			externalId: entity.externalId,
			entitySchemaSlug: entity.entitySchemaSlug,
			pluginKey: yield* requirePluginKey(pluginKeyById, entity.entitySchemaPluginId),
		} satisfies ArchiveEntityDependency["identity"];
	}
	return { kind: "unmanaged" } satisfies ArchiveEntityDependency["identity"];
});

const transientEvidenceSchemas = (context: {
	readonly definitionSnapshots: ReadonlyArray<DefinitionSnapshot>;
}): ReadonlyArray<BackupExcludedEventSchema> => {
	const schemas = new Map<string, BackupExcludedEventSchema>();
	for (const snapshot of context.definitionSnapshots) {
		for (const entitySchema of Object.values(snapshot.entitySchemas)) {
			for (const { transient, eventSchema } of entitySchema.userState?.evidence ?? []) {
				if (transient) {
					const excluded = {
						slug: eventSchema.slug,
						entitySchemaSlug: eventSchema.entitySchemaSlug,
						pluginId: eventSchema.owner.kind === "kernel" ? null : entitySchema.pluginId,
					};
					schemas.set(JSON.stringify(excluded), excluded);
				}
			}
		}
	}
	return [...schemas.values()];
};

export class BackupPluginUnreadable extends Schema.TaggedError<
	BackupPluginUnreadable,
	{ readonly brand: unique symbol }
>()("BackupPluginUnreadable", { packageId: PluginPackageId }) {}

export class BackupExportSnapshot extends Context.Service<BackupExportSnapshot>()(
	"@ryot-io/kernel-backend/modules/backups/export/snapshot/BackupExportSnapshot",
	{
		make: Effect.gen(function* () {
			const auth = yield* AuthRepository;
			const applications = yield* ApplicationsRepository;
			const pageArtifacts = yield* ClientArtifactsRepository;
			const events = yield* EventsRepository;
			const fs = yield* FileSystem.FileSystem;
			const plugins = yield* PluginRepository;
			const entities = yield* EntitiesRepository;
			const uploads = yield* ManagedAssetsService;
			const definitionRepository = yield* DefinitionRepository;
			const savedViews = yield* SavedViewsRepository;
			const automations = yield* AutomationsRepository;
			const integrations = yield* IntegrationsRepository;
			const relationships = yield* RelationshipsRepository;
			const installations = yield* PluginInstallationRepository;
			const exportRepository = yield* BackupExportRepository;
			const staging = yield* BackupStaging;

			const readExportContext = Effect.fn("BackupExportSnapshot.readExportContext")(function* (
				userId: UserId,
				definitions: DefinitionSnapshot,
			) {
				const systemPlugins = yield* plugins.listActiveSystemPlugins(pluginRecordLimit + 1);
				const [unreadable] = yield* plugins.listUnreadablePrivateForUser(userId);
				if (unreadable) {
					return yield* new BackupPluginUnreadable({ packageId: unreadable.packageId });
				}
				const privatePlugins = yield* plugins.listPrivateForUser(userId, pluginRecordLimit + 1);
				if (systemPlugins.length + privatePlugins.length > pluginRecordLimit) {
					return yield* archiveError(
						"count_mismatch",
						"Backup plugin metadata record limit exceeded",
						"private-plugins.ndjson",
					);
				}
				const installedPlugins = [...systemPlugins, ...privatePlugins].map((plugin) => ({
					id: plugin.id,
					scope: plugin.scope,
					manifest: plugin.manifest,
					client: plugin.manifest.client,
					contentHash: plugin.contentHash,
					metadata: plugin.manifest.metadata,
					providers: plugin.manifest.providers,
					version: plugin.manifest.metadata.version,
					configSchema: plugin.manifest.configSchema,
					packageId: plugin.manifest.metadata.packageId,
					userSettingsSchema: plugin.manifest.userSettingsSchema,
					integrationProviders: plugin.manifest.integrationProviders,
					signalSchemaSlugs: plugin.manifest.signalSchemas.map(({ slug }) => slug),
					relationshipSchemaSlugs: plugin.manifest.relationshipSchemas.map(({ slug }) => slug),
				}));
				const pluginByKey = new Map(
					installedPlugins.map((plugin) => [pluginPackageKey(plugin), plugin]),
				);
				const pluginKeyById = new Map(
					installedPlugins.map((plugin) => [plugin.id, pluginPackageKey(plugin)]),
				);
				return {
					pluginByKey,
					pluginKeyById,
					privatePlugins,
					installedPlugins,
					pluginIdForKey: (pluginKey: null | string) =>
						pluginKey ? pluginByKey.get(pluginKey)?.id : null,
					definitionSnapshots: [
						definitions,
						...privateDefinitionSnapshots(privatePlugins).values(),
					],
					...definitionLookups(definitions, privateDefinitionSnapshots(privatePlugins)),
				};
			});

			type BackupExportContext = Effect.Success<ReturnType<typeof readExportContext>>;

			/** The document a live publication reads, or null when what it publishes is gone. */
			const livePublicationDocument = (
				definition: PublicationDefinition,
				context: BackupExportContext,
			): null | RyotQLDocument => {
				const published = definition.page;
				if (published.kind === "kernel") {
					const [definitions] = context.definitionSnapshots;
					return definitions ? kernelPublicationDocument(definitions) : null;
				}
				const plugin = context.pluginByKey.get(pluginPackageKey(published));
				return plugin
					? publishedPluginDocument(
							PluginId.make(plugin.id),
							plugin.manifest.queries ?? null,
							definition,
						).document
					: null;
			};

			const readExportData = Effect.fn("BackupExportSnapshot.readExportData")(function* (
				userId: UserId,
				context: BackupExportContext,
				runId: BackupRunId,
				cursors: ExportCursors,
				includeMetadata: boolean,
			) {
				const profile = yield* auth.getPortableProfile(userId);
				if (!profile) {
					return yield* archiveError("invalid_entry", "Backup user does not exist");
				}
				const allStoredInstallations = yield* installations.listHydratedForUser(
					userId,
					pluginRecordLimit + 1,
				);
				if (allStoredInstallations.length > pluginRecordLimit) {
					return yield* archiveError(
						"count_mismatch",
						"Backup installation metadata record limit exceeded",
						"installations.ndjson",
					);
				}
				const { pluginKeyById, privatePlugins, installedPlugins } = context;
				const getEntitySchema = (entity: PortableEntityRecord) =>
					context.entitySchema(entity.entitySchemaSlug, entity.entitySchemaPluginId);
				const installedPluginIds = new Set(installedPlugins.map(({ id }) => id));
				const storedInstallations = allStoredInstallations.filter(({ pluginId }) =>
					installedPluginIds.has(pluginId),
				);
				const userEntities = yield* entities.listUserEntitiesForBackup(userId, {
					limit: exportPageSize,
					afterId: cursors.entities,
				});
				const dependencyRows = yield* staging.listRecords(
					runId,
					"entity-dependencies.ndjson",
					cursors.dependencies,
					exportPageSize,
				);
				const dependencies = yield* entities.listGlobalEntitiesByIdsForBackup(
					dependencyRows.map(({ id }) => EntityId.make(id)),
				);
				const privatePluginIds = new Set(privatePlugins.map(({ id }) => id));
				if (
					dependencies.some(
						({ entitySchemaPluginId }) =>
							entitySchemaPluginId !== null && privatePluginIds.has(entitySchemaPluginId),
					)
				) {
					return yield* archiveError(
						"invalid_entry",
						"Backup private entity cannot be exported as a global dependency",
					);
				}
				const storedRelationships = yield* relationships.listUserRelationshipsForBackup(userId, {
					limit: exportPageSize,
					afterId: cursors.relationships,
				});
				const storedIntegrations = yield* integrations.listForBackup(userId, {
					limit: exportPageSize,
					afterId: cursors.integrations,
				});
				const storedViews = yield* savedViews.listForBackup(userId, {
					limit: exportPageSize,
					afterId: cursors.views,
				});
				const storedReminders = yield* exportRepository.listReminders(userId, {
					limit: exportPageSize,
					afterId: cursors.reminders,
				});
				const storedOverrides = yield* exportRepository.listSavedViewOverrides(userId, {
					limit: exportPageSize,
					after: cursors.viewOverrides,
				});
				const storedCalendarOverrides = yield* exportRepository.listCalendarSourceOverrides(
					userId,
					{ limit: exportPageSize, after: cursors.calendar },
				);
				const storedPublications = yield* exportRepository.listPublications(userId, {
					limit: exportPageSize,
					afterId: cursors.publications,
				});
				const storedFoldValues = yield* exportRepository.listFoldValues(userId, {
					limit: exportPageSize,
					after: cursors.foldValues,
				});
				const lastFoldValue = storedFoldValues.at(-1);
				const foldValueRecords = storedFoldValues.flatMap((row) => {
					const pluginKey = pluginKeyById.get(row.pluginId);
					return pluginKey === undefined
						? []
						: [{ pluginKey, value: row.value, entityId: row.entityId }];
				});
				const reminderRecords: ArchiveReminder[] = yield* Effect.forEach(storedReminders, (row) =>
					Schema.decodeUnknownEffect(ARCHIVE_CODECS["reminders.ndjson"])({
						id: row.id,
						state: row.state,
						reason: row.reason,
						message: row.message,
						outcome: row.outcome,
						entityId: row.entityId,
						timezone: row.timezone,
						entityTitle: row.entityTitle,
						replacementId: row.replacementId,
						parentEntityId: row.parentEntityId,
						originalSchedule: row.originalSchedule,
						createdAt: row.createdAt.toISOString(),
						updatedAt: row.updatedAt.toISOString(),
						dueAt: row.dueAt?.toISOString() ?? null,
						settledAt: row.settledAt?.toISOString() ?? null,
						processingAt: row.processingAt?.toISOString() ?? null,
					}).pipe(
						Effect.mapError(() => archiveError("invalid_entry", "Backup reminder data is invalid")),
					),
				);
				const storedSubscriptions = yield* automations.listNotificationSubscriptionsForBackup(
					userId,
					{ limit: exportPageSize, afterId: cursors.subscriptions },
				);
				const entityDependencies: ArchiveEntityDependency[] = yield* Effect.forEach(
					dependencies,
					(entity) =>
						Effect.gen(function* () {
							const identity = yield* dependencyIdentity(entity, pluginKeyById);
							const portable = yield* toArchiveEntity(entity, pluginKeyById);
							const reference = {
								id: portable.id,
								name: portable.name,
								provider: portable.provider,
								externalId: portable.externalId,
								entitySchemaSlug: portable.entitySchemaSlug,
								entitySchemaPluginKey: portable.entitySchemaPluginKey,
							};
							if (identity.kind === "bootstrap") {
								return {
									...reference,
									identity,
									kind: "bootstrap-reference",
									externalId: identity.externalId,
								} satisfies ArchiveEntityDependency;
							}
							if (
								identity.kind === "provider" &&
								entity.externalId !== null &&
								context.pluginByKey
									.get(identity.pluginKey)
									?.providers.some(
										(provider) =>
											provider.slug === identity.providerSlug &&
											provider.rootEntitySchemaSlug === entity.entitySchemaSlug,
									)
							) {
								return {
									...reference,
									identity,
									kind: "provider-reference",
									externalId: entity.externalId,
								} satisfies ArchiveEntityDependency;
							}
							return {
								...portable,
								identity,
								kind: "snapshot",
								translations: [],
							} satisfies ArchiveEntityDependency;
						}),
				);
				const relationshipRecords: ArchiveRelationship[] = yield* Effect.forEach(
					storedRelationships,
					(relationship) =>
						Effect.gen(function* () {
							return {
								scope: "user",
								id: relationship.id,
								...(relationship.key === null ? {} : { key: relationship.key }),
								sourceEntityId: relationship.sourceEntityId,
								targetEntityId: relationship.targetEntityId,
								createdAt: relationship.createdAt.toISOString(),
								relationshipSchemaSlug: relationship.relationshipSchemaSlug,
								properties: yield* storedJsonObject(relationship.properties),
								relationshipSchemaPluginKey: relationship.relationshipSchemaPluginId
									? yield* requirePluginKey(pluginKeyById, relationship.relationshipSchemaPluginId)
									: null,
							} satisfies ArchiveRelationship;
						}),
				);
				const homeSavedViews = new Set(
					allStoredInstallations.flatMap(({ homeSavedView }) =>
						homeSavedView === null ? [] : [savedViewReferenceKey(homeSavedView)],
					),
				);
				const portablePackages = new Map(
					installedPlugins.map((plugin) => [
						plugin.id,
						{ scope: plugin.scope, packageId: plugin.packageId },
					]),
				);
				const installationById = new Map(allStoredInstallations.map((state) => [state.id, state]));
				const requireInstallation = (installationId: null | string, message: string) => {
					if (installationId === null) {
						return Effect.succeed(null);
					}
					const installation = installationById.get(installationId);
					return installation
						? Effect.succeed(installation)
						: archiveError("invalid_entry", message);
				};
				const viewRecords: ArchiveSavedView[] = (yield* Effect.forEach(storedViews, (view) =>
					Effect.gen(function* () {
						const installation = yield* requireInstallation(
							view.pluginInstallationId,
							"Backup saved view references unavailable plugin installation",
						);
						const viewPluginId = installation?.pluginId ?? null;
						const definitionPluginId =
							view.isBuiltin && view.reference.kind === "plugin" ? view.reference.pluginId : null;
						const viewDefinition = context.savedView(view.slug, definitionPluginId);
						const referencePluginId = view.isBuiltin ? definitionPluginId : viewPluginId;
						const qualified = {
							pluginKey: referencePluginId
								? yield* requirePluginKey(pluginKeyById, referencePluginId)
								: null,
						};
						if (!view.isBuiltin) {
							const {
								sort: _sort,
								filter: _filter,
								reference: _reference,
								pluginInstallationId: _installationId,
								...portableView
							} = view;
							const renderer =
								view.renderer.kind === "plugin"
									? {
											kind: "plugin" as const,
											exportName: view.renderer.exportName,
											pluginKey: yield* requirePluginKey(pluginKeyById, view.renderer.pluginId),
										}
									: view.renderer;
							return [
								{
									...portableView,
									name: archiveDisplayText(pluginKeyById, view.name),
									arguments: yield* exportSavedArguments(
										view.dataSources,
										view.arguments ?? {},
										pluginKeyById,
									),
									...(view.filter === undefined ? {} : { filter: view.filter }),
									...(view.sort === undefined ? {} : { sort: view.sort }),
									...qualified,
									renderer,
									kind: "custom" as const,
									isBuiltin: false as const,
									dataSources: yield* exportQueryPluginReferences(
										view.dataSources,
										portablePackages,
									),
									settings: yield* exportRendererSettings(
										view.renderer,
										view.settings,
										pluginKeyById,
									),
								},
							];
						}
						return viewDefinition &&
							view.sortOrder === viewDefinition.sortOrder &&
							!view.isHidden &&
							!homeSavedViews.has(savedViewReferenceKey(view.reference))
							? []
							: [
									{
										id: view.id,
										slug: view.slug,
										isHidden: view.isHidden,
										sortOrder: view.sortOrder,
										...qualified,
										isBuiltin: true as const,
										kind: "builtin-override" as const,
									},
								];
					}),
				)).flat();
				for (const override of storedOverrides) {
					if (!context.savedView(override.slug, override.pluginId)) {
						return yield* archiveError(
							"invalid_entry",
							"Backup references an unavailable retained saved view",
						);
					}
					viewRecords.push({
						isBuiltin: true,
						slug: override.slug,
						kind: "builtin-override",
						isHidden: override.isHidden,
						sortOrder: override.sortOrder,
						id: builtinSavedViewId(userId, definitionOwner(override.pluginId), override.slug),
						pluginKey:
							override.pluginId === null
								? null
								: yield* requirePluginKey(pluginKeyById, override.pluginId),
					});
				}
				const calendarSourceOverrideRecords: ArchiveCalendarSourceOverride[] = [];
				for (const override of storedCalendarOverrides) {
					const pluginKey = pluginKeyById.get(override.pluginId);
					if (!pluginKey || !context.calendarSource(override.slug, override.pluginId)) {
						continue;
					}
					calendarSourceOverrideRecords.push({
						pluginKey,
						slug: override.slug,
						isHidden: override.isHidden,
					});
				}
				const publicationRecords: ArchivePublication[] = [];
				for (const row of storedPublications) {
					const archived = {
						id: row.id,
						icon: row.icon,
						title: row.title,
						description: row.description,
						showOwnerName: row.showOwnerName,
						createdAt: row.createdAt.toISOString(),
					};
					const document =
						row.snapshot?.document ?? livePublicationDocument(row.definition, context);
					if (!document) {
						continue;
					}
					if (!row.snapshot) {
						const values = yield* savedArgumentSources(document, row.definition.arguments, true);
						const existing = yield* exportRepository.findPublicationSources(
							userId,
							values.sources.map(({ source }) => source),
						);
						if (
							values.sources.some(({ source }) => {
								if (source.kind === "collection") {
									return !existing.collections.has(source.collectionId);
								}
								if (source.reference.kind === "custom") {
									return !existing.customViews.has(source.reference.savedViewId);
								}
								return !context.savedView(
									source.reference.slug,
									source.reference.kind === "plugin" ? source.reference.pluginId : null,
								);
							})
						) {
							continue;
						}
					}
					const archivedDocument = yield* exportQueryPluginReferences(document, portablePackages);
					if (!archivedDocument) {
						return yield* archiveError("invalid_entry", "Publication document is missing");
					}
					let snapshot: ArchivePublication["snapshot"] = null;
					if (row.snapshot) {
						const captured = row.snapshot;
						snapshot = {
							result: captured.result,
							settings: captured.settings,
							arguments: yield* exportSavedArguments(document, captured.arguments, pluginKeyById),
							composition: {
								...captured.composition,
								artifacts: yield* Effect.forEach(
									clientPageArtifactHashes(captured.composition.identity),
									(hash) =>
										Effect.map(pageArtifacts.loadClientArtifact(hash), describeClientArtifact),
								),
							},
						};
					}
					publicationRecords.push({
						...archived,
						snapshot,
						document: archivedDocument,
						definition: {
							...row.definition,
							arguments: yield* exportSavedArguments(
								document,
								row.definition.arguments,
								pluginKeyById,
								true,
							),
						},
					});
				}
				const subscriptionRecords: ArchiveNotificationSubscription[] = yield* Effect.forEach(
					storedSubscriptions.filter(({ isActive, metadata }) => !isActive || metadata !== null),
					({ metadata, isActive, signalSchemaSlug, signalSchemaPluginId }) =>
						Effect.gen(function* () {
							return {
								metadata,
								isActive,
								signalSchemaSlug,
								signalSchemaPluginKey: signalSchemaPluginId
									? yield* requirePluginKey(pluginKeyById, signalSchemaPluginId)
									: null,
							};
						}),
				);
				const referencedInstallationIds = new Set(
					yield* exportRepository.listReferencedInstallationIds(userId, pluginRecordLimit + 1),
				);
				const application = includeMetadata ? yield* applications.defaultFor(userId) : null;
				const portableHome = (home: NonNullable<typeof application>["home"]) =>
					home.map(({ action, ...shortcut }) => {
						const installation = installationById.get(action.installationId);
						const key = installation && pluginKeyById.get(installation.pluginId);
						if (key) {
							referencedInstallationIds.add(action.installationId);
						}
						return { ...shortcut, action: { ...action, installationId: key ?? "unavailable" } };
					});
				const portableDestination = (key: string) => {
					if (!key.startsWith("v:") && !key.startsWith("p:")) {
						return key;
					}
					const end = key.startsWith("v:") ? key.lastIndexOf(":") : key.length;
					const id = key.slice(2, end);
					const installation = installationById.get(id);
					const portable = installation && pluginKeyById.get(installation.pluginId);
					if (portable) {
						referencedInstallationIds.add(id);
					}
					return key.slice(0, 2) + (portable ?? "missing:" + id) + key.slice(end);
				};
				const portablePresentation = ({
					forms,
					layout,
				}: NonNullable<typeof application>["presentation"]) => ({
					forms: forms.map((form) => ({ ...form, key: portableDestination(form.key) })),
					layout: layout && {
						...layout,
						pages: layout.pages?.map(portableDestination) ?? null,
						actions: layout.actions?.map(portableDestination) ?? null,
						summaries: layout.summaries?.map(portableDestination) ?? null,
					},
				});
				const rules = includeMetadata
					? (yield* applications.rules(userId)).map(({ record }) =>
							Object.assign({}, record, { channelId: null }),
						)
					: [];
				const questions = includeMetadata ? (yield* applications.loadLibrary(userId)).saved : [];
				const portableApp = (app: NonNullable<typeof application>) => ({
					...(app.origin ? { origin: app.origin } : {}),
					...(app.settings ? { settings: app.settings } : {}),
					home: portableHome(app.home),
					presentation: portablePresentation(app.presentation),
					pinnedActions: app.pinnedActions.map(portableDestination),
					selection: app.selection?.map(portableDestination) ?? null,
					previousHome:
						app.undoTracker || app.previousHome === null ? null : portableHome(app.previousHome),
					previousPinnedActions: app.undoTracker
						? []
						: app.previousPinnedActions.map(portableDestination),
					previousSelection: app.undoTracker
						? null
						: (app.previousSelection?.map(portableDestination) ?? null),
					pagePreferences: app.pagePreferences.map(({ key, sort, layout }) => ({
						sort,
						layout,
						key: portableDestination(key),
					})),
					previousPresentation:
						app.undoTracker || !app.previousPresentation
							? null
							: portablePresentation(app.previousPresentation),
				});
				const additionalApps = [];
				if (application) {
					for (const head of yield* applications.listApps(userId)) {
						if (head.isDefault) {
							continue;
						}
						const other = yield* applications.defaultFor(userId, head.id);
						if (other) {
							additionalApps.push(portableApp(other));
						}
					}
				}
				const portableProfile = application
					? { ...profile, additionalApps, application: portableApp(application) }
					: profile;
				const installationRecords: ArchiveInstallation[] = yield* Effect.forEach(
					storedInstallations.filter(
						(state) =>
							includeMetadata &&
							(!isDefaultSystemInstallation(state) || referencedInstallationIds.has(state.id)),
					),
					(state) =>
						Effect.gen(function* () {
							const plugin = installedPlugins.find(({ id }) => id === state.pluginId);
							return {
								configuredSecretPaths: [],
								sortOrder: state.sortOrder,
								hiddenIntent: state.isHidden,
								healthReason: state.healthReason,
								isInitialized: state.isInitialized,
								createdAt: state.createdAt.toISOString(),
								updatedAt: state.updatedAt.toISOString(),
								incompatibilityReason: state.incompatibilityReason,
								userSettings: yield* storedJsonObject(state.userSettings),
								packageKey: yield* requirePluginKey(pluginKeyById, state.pluginId),
								lifecycleIntent: installationLifecycleIntent(state.health, state.isHidden),
								config: plugin?.scope === "system" ? {} : yield* storedJsonObject(state.config),
								homeSavedView:
									state.homeSavedView === null
										? null
										: yield* archiveSavedViewReference(pluginKeyById, state.homeSavedView),
							};
						}),
				);
				const integrationRecords: ArchiveIntegration[] = yield* Effect.forEach(
					storedIntegrations,
					(integration) =>
						Effect.gen(function* () {
							const installation = yield* requireInstallation(
								integration.pluginInstallationId,
								`Backup integration '${integration.id}' references unavailable plugin installation`,
							);
							return {
								id: integration.id,
								lot: integration.lot,
								name: integration.name,
								configuredSecretPaths: [],
								provider: integration.provider,
								sourceKey: integration.sourceKey,
								isDisabled: integration.isDisabled,
								extraSettings: integration.extraSettings,
								minimumProgress: integration.minimumProgress,
								maximumProgress: integration.maximumProgress,
								createdAt: integration.createdAt.toISOString(),
								updatedAt: integration.updatedAt.toISOString(),
								lastFinishedAt: integration.lastFinishedAt?.toISOString() ?? null,
								providerSpecifics: yield* storedJsonObject(integration.providerSpecifics),
								packageKey: installation
									? yield* requirePluginKey(pluginKeyById, installation.pluginId)
									: null,
							};
						}),
				);
				const propertyRecords: BackupPropertyRecord[] = [];
				const snapshotDependencyIds = new Set(
					entityDependencies
						.filter((dependency) => dependency.kind === "snapshot")
						.map(({ id }) => id),
				);
				for (const entity of [
					...userEntities,
					...dependencies.filter(({ id }) => snapshotDependencyIds.has(id)),
				]) {
					const propertiesSchema = getEntitySchema(entity)?.propertiesSchema;
					if (propertiesSchema) {
						propertyRecords.push({ propertiesSchema, properties: entity.properties });
					}
				}
				for (const translation of entityDependencies.flatMap((dependency) =>
					dependency.kind === "snapshot"
						? dependency.translations.map((record) => ({ record, dependency }))
						: [],
				)) {
					const stored = dependencies.find((entity) => entity.id === translation.dependency.id);
					const propertiesSchema = stored ? getEntitySchema(stored)?.propertiesSchema : undefined;
					if (propertiesSchema && translation.record.properties) {
						propertyRecords.push({ propertiesSchema, properties: translation.record.properties });
					}
				}
				for (const relationship of relationshipRecords) {
					const stored = storedRelationships.find(({ id }) => id === relationship.id);
					const propertiesSchema = stored
						? context.relationshipSchema(
								relationship.relationshipSchemaSlug,
								stored.relationshipSchemaPluginId,
							)?.propertiesSchema
						: undefined;
					if (propertiesSchema) {
						propertyRecords.push({ propertiesSchema, properties: relationship.properties });
					}
				}
				for (const view of viewRecords) {
					if (view.kind === "custom" && view.renderer.kind === "plugin") {
						const page = context.pluginByKey.get(view.renderer.pluginKey)?.client?.exports?.[
							view.renderer.exportName
						];
						if (page?.kind === "page") {
							propertyRecords.push({
								properties: view.settings,
								propertiesSchema: page.settingsSchema,
							});
						}
					}
				}
				let privatePluginBytes = 0;
				return {
					propertyRecords,
					entityDependencies,
					savedViews: viewRecords,
					reminders: reminderRecords,
					foldValues: foldValueRecords,
					integrations: integrationRecords,
					publications: publicationRecords,
					installations: installationRecords,
					relationships: relationshipRecords,
					notificationSubscriptions: subscriptionRecords,
					calendarSourceOverrides: calendarSourceOverrideRecords,
					entities: yield* Effect.forEach(userEntities, (entity) =>
						toArchiveEntity(entity, pluginKeyById),
					),
					profile: {
						...portableProfile,
						...(questions.length ? { questions } : {}),
						...(rules.length ? { rules } : {}),
					},
					hasRecords:
						userEntities.length +
							dependencyRows.length +
							storedRelationships.length +
							storedIntegrations.length +
							storedViews.length +
							storedReminders.length +
							storedPublications.length +
							storedFoldValues.length +
							storedSubscriptions.length +
							storedOverrides.length +
							storedCalendarOverrides.length >
						0,
					nextCursors: {
						views: storedViews.at(-1)?.id ?? cursors.views,
						entities: userEntities.at(-1)?.id ?? cursors.entities,
						reminders: storedReminders.at(-1)?.id ?? cursors.reminders,
						calendar: storedCalendarOverrides.at(-1) ?? cursors.calendar,
						viewOverrides: storedOverrides.at(-1) ?? cursors.viewOverrides,
						dependencies: dependencyRows.at(-1)?.id ?? cursors.dependencies,
						publications: storedPublications.at(-1)?.id ?? cursors.publications,
						integrations: storedIntegrations.at(-1)?.id ?? cursors.integrations,
						relationships: storedRelationships.at(-1)?.id ?? cursors.relationships,
						subscriptions: storedSubscriptions.at(-1)?.id ?? cursors.subscriptions,
						foldValues: lastFoldValue
							? { entityId: lastFoldValue.entityId, pluginId: lastFoldValue.pluginId }
							: cursors.foldValues,
					} satisfies ExportCursors,
					privatePlugins: yield* Effect.forEach(includeMetadata ? privatePlugins : [], (plugin) =>
						Effect.gen(function* () {
							const compiledArtifacts = yield* plugins.listCompiledPackageArtifacts(plugin.id);
							const compiledClient = compiledArtifacts.compiledClient
								? yield* Schema.decodeEffect(PluginClientArtifact)(
										compiledArtifacts.compiledClient,
									).pipe(
										Effect.mapError(() =>
											archiveError(
												"invalid_entry",
												"Backup private client artifact package identity is invalid",
											),
										),
									)
								: undefined;
							if (
								compiledClient &&
								compiledClient.packageId !== plugin.manifest.metadata.packageId
							) {
								return yield* archiveError(
									"invalid_entry",
									"Backup private client artifact package identity is invalid",
								);
							}
							const record = {
								manifest: plugin.manifest,
								contentHash: plugin.contentHash,
								catalogs: compiledArtifacts.catalogs,
								source: compiledArtifacts.source.files,
								version: plugin.manifest.metadata.version,
								packageId: plugin.manifest.metadata.packageId,
								compiledScripts: compiledArtifacts.compiledScripts,
								recordedManifest: compiledArtifacts.recordedManifest,
								key: yield* requirePluginKey(pluginKeyById, plugin.id),
								...(compiledClient ? { compiledClient } : {}),
							};
							const encoded = yield* Effect.try({
								try: () =>
									encodeArchiveJsonLine(
										ARCHIVE_CODECS["private-plugins.ndjson"],
										recordedPrivatePlugin(record),
										"private-plugins.ndjson",
									),
								catch: (error) =>
									error instanceof BackupArchiveError
										? error
										: archiveError(
												"invalid_entry",
												"Private plugin encoding failed",
												"private-plugins.ndjson",
											),
							});
							privatePluginBytes += encoded.byteLength;
							if (privatePluginBytes > ARCHIVE_LIMITS.maxMetadataEntryBytes) {
								return yield* archiveEntryTooLarge(
									"private-plugins.ndjson",
									privatePluginBytes,
									ARCHIVE_LIMITS.maxMetadataEntryBytes,
								);
							}
							return record;
						}),
					),
				};
			});

			const readEventPage = Effect.fn("BackupExportSnapshot.readEventPage")(function* (input: {
				userId: UserId;
				afterId?: EventId | undefined;
				pluginKeyById: ReadonlyMap<string, string>;
				excluded: ReadonlyArray<BackupExcludedEventSchema>;
			}) {
				const rows = yield* events.listUserEventsForBackup({
					userId: input.userId,
					limit: exportPageSize,
					afterId: input.afterId,
					excluded: input.excluded,
				});
				const records: ArchiveEvent[] = yield* Effect.forEach(rows, (row) =>
					Effect.gen(function* () {
						return {
							id: row.id,
							entityId: row.entityId,
							orderKey: row.orderKey ?? row.id,
							eventSchemaSlug: row.eventSchemaSlug,
							sessionEntityId: row.sessionEntityId,
							createdAt: row.createdAt.toISOString(),
							updatedAt: row.updatedAt.toISOString(),
							occurredAt: row.occurredAt.toISOString(),
							properties: yield* storedJsonObject(row.properties),
							orderCreatedAt: (row.orderCreatedAt ?? row.createdAt).toISOString(),
							eventSchemaPluginKey: row.eventSchemaPluginId
								? yield* requirePluginKey(input.pluginKeyById, row.eventSchemaPluginId)
								: null,
						} satisfies ArchiveEvent;
					}),
				);
				const lastRecord = records.at(-1);
				return {
					records,
					nextAfterId: lastRecord ? EventId.make(lastRecord.id) : null,
					schemas: new Map(
						rows.map((row) => [
							row.entityId,
							{ slug: row.entitySchemaSlug, pluginId: row.entitySchemaPluginId },
						]),
					),
				};
			});

			const eachEventPage = <E, R>(
				userId: UserId,
				pluginKeyById: ReadonlyMap<string, string>,
				excluded: ReadonlyArray<BackupExcludedEventSchema>,
				handle: (page: BackupEventPage) => Effect.Effect<void, E, R>,
			) =>
				Effect.gen(function* () {
					let afterId: EventId | undefined;
					let hasNextPage = true;
					while (hasNextPage) {
						const page = yield* readEventPage({ userId, afterId, excluded, pluginKeyById });
						yield* handle(page);
						if (page.nextAfterId === null) {
							hasNextPage = false;
						} else {
							afterId = page.nextAfterId;
						}
					}
				});

			const prepareExportPage = Effect.fn("BackupExportSnapshot.prepareExportPage")(function* (
				userId: UserId,
				eventsPath: string,
				runId: BackupRunId,
				cursors: ExportCursors,
				includeMetadata: boolean,
				includeEvents: boolean,
				context: BackupExportContext,
			) {
				const data = yield* readExportData(userId, context, runId, cursors, includeMetadata);
				const { pluginByKey, pluginKeyById, pluginIdForKey } = context;
				const getEntitySchema = (entity: ArchiveUserEntity | ArchiveEntityDependency) =>
					context.entitySchema(
						entity.entitySchemaSlug,
						pluginIdForKey(entity.entitySchemaPluginKey),
					);
				const getSignalSchema = (subscription: ArchiveNotificationSubscription) =>
					context.signalSchema(
						subscription.signalSchemaSlug,
						pluginIdForKey(subscription.signalSchemaPluginKey),
					);
				const eventPropertiesSchema = (event: ArchiveEvent, page: BackupEventPage) => {
					const entitySchema = page.schemas.get(event.entityId);
					return entitySchema
						? definitionForPlugin(
								context.entitySchema(entitySchema.slug, entitySchema.pluginId)?.eventSchemas[
									event.eventSchemaSlug
								],
								pluginIdForKey(event.eventSchemaPluginKey),
							)?.propertiesSchema
						: undefined;
				};
				const additionalPropertyRecords: BackupPropertyRecord[] = [];
				for (const state of data.installations) {
					const plugin = pluginByKey.get(state.packageKey);
					if (!plugin) {
						return yield* archiveError(
							"invalid_entry",
							"Backup references unavailable plugin installation",
						);
					}
					if (plugin.userSettingsSchema) {
						additionalPropertyRecords.push({
							properties: state.userSettings,
							propertiesSchema: plugin.userSettingsSchema,
						});
					}
					if (plugin.scope === "system") {
						continue;
					}
					yield* parsePropertyValues({
						kind: "Plugin config",
						properties: state.config,
						propertiesSchema: plugin.configSchema,
						...(state.lifecycleIntent === "needs-configuration" ||
						state.lifecycleIntent === "incompatible"
							? {
									allowedMissingRequiredPaths: concretePluginConfigSecretPaths(
										plugin.configSchema,
										state.config,
									),
								}
							: {}),
					}).pipe(Effect.mapError((error) => archiveError("invalid_entry", error.message)));
					additionalPropertyRecords.push({
						properties: state.config,
						propertiesSchema: plugin.configSchema,
					});
				}
				for (const integration of data.integrations) {
					const plugin =
						integration.packageKey === null ? undefined : pluginByKey.get(integration.packageKey);
					const settingsSchema = resolveIntegrationSettingsSchema(
						integration,
						plugin?.integrationProviders,
					);
					if (!settingsSchema) {
						return yield* archiveError(
							"invalid_entry",
							"Backup references unavailable integration provider",
						);
					}
					yield* parsePropertyValues({
						kind: "Integration settings",
						propertiesSchema: settingsSchema,
						properties: integration.providerSpecifics,
					}).pipe(Effect.mapError((error) => archiveError("invalid_entry", error.message)));
					additionalPropertyRecords.push({
						propertiesSchema: settingsSchema,
						properties: integration.providerSpecifics,
					});
				}
				for (const subscription of data.notificationSubscriptions) {
					const propertiesSchema = yield* requireNotificationMetadataSchema(
						subscription,
						getSignalSchema(subscription)?.propertiesSchema,
					);
					if (propertiesSchema && isJsonObject(subscription.metadata)) {
						additionalPropertyRecords.push({ propertiesSchema, properties: subscription.metadata });
					}
				}
				for (const publication of data.publications) {
					if (publication.document.parameters) {
						for (const values of yield* publicationArguments(publication)) {
							additionalPropertyRecords.push({
								properties: values.bound,
								propertiesSchema: publication.document.parameters,
							});
						}
					}
				}
				const collectedLocators = new Map<string, ManagedAssetLocator>();
				collectManagedAssetLocatorsInto(data.propertyRecords, collectedLocators);
				collectManagedAssetLocatorsInto(additionalPropertyRecords, collectedLocators);
				for (const publication of data.publications) {
					for (const locator of managedAssetLocators(publication.snapshot)) {
						collectedLocators.set(managedAssetLocatorKey(locator), locator);
					}
				}
				const requestedLocators = sortedManagedAssetLocators(collectedLocators);
				const managedAssets = yield* uploads.verifyManagedAssetOwnership(userId, requestedLocators);
				const archiveLocators = new Map<string, AssetLocator>(
					managedAssets.map((asset) => [
						managedAssetLocatorKey({ key: asset.key, type: asset.provider }),
						rewriteAssetLocatorForArchive({ key: asset.key, type: asset.provider }, asset.sha256),
					]),
				);
				const redactions: string[] = [];
				let redactionBytes = 0;
				const transformProperties = Effect.fn(function* (
					properties: Record<string, unknown>,
					propertiesSchema: PropertySchema<unknown>,
					path: string,
					locators: ReadonlyMap<string, AssetLocator> = archiveLocators,
				) {
					const redacted = redactSchemaSecrets(
						yield* storedJsonObject(properties),
						propertiesSchema,
						path,
					);
					redactions.push(...redacted.redactions);
					redactionBytes += redacted.redactions.reduce(
						(size, pointer) => size + utf8ByteLength(pointer) + 4,
						0,
					);
					if (redactionBytes > ARCHIVE_LIMITS.maxMetadataEntryBytes) {
						return yield* archiveEntryTooLarge(
							"manifest.json",
							redactionBytes,
							ARCHIVE_LIMITS.maxMetadataEntryBytes,
						);
					}
					return yield* rewriteManagedAssetLocators(
						redacted.redacted,
						propertiesSchema,
						locators,
					).pipe(Effect.mapError(archiveReferenceError));
				});
				const exportedEntities: ArchiveUserEntity[] = [];
				for (const entity of data.entities) {
					const propertiesSchema = getEntitySchema(entity)?.propertiesSchema;
					if (!propertiesSchema) {
						return yield* archiveError(
							"invalid_entry",
							`Backup references unavailable entity schema '${entity.entitySchemaSlug}'`,
						);
					}
					exportedEntities.push({
						...entity,
						properties: yield* transformProperties(
							entity.properties,
							propertiesSchema,
							`/entities/${entity.id}/properties`,
						),
					});
				}
				const entityDependencies: ArchiveEntityDependency[] = [];
				for (const dependency of data.entityDependencies) {
					if (dependency.kind !== "snapshot") {
						entityDependencies.push(dependency);
						continue;
					}
					const propertiesSchema = getEntitySchema(dependency)?.propertiesSchema;
					if (!propertiesSchema) {
						return yield* archiveError(
							"invalid_entry",
							`Backup references unavailable entity schema '${dependency.entitySchemaSlug}'`,
						);
					}
					const entityTranslations = [];
					for (const [index, translation] of dependency.translations.entries()) {
						entityTranslations.push({
							...translation,
							properties:
								translation.properties === null
									? null
									: yield* transformProperties(
											translation.properties,
											propertiesSchema,
											`/entity-dependencies/${dependency.id}/translations/${index}/properties`,
										),
						});
					}
					entityDependencies.push({
						...dependency,
						translations: entityTranslations,
						properties: yield* transformProperties(
							dependency.properties,
							propertiesSchema,
							`/entity-dependencies/${dependency.id}/properties`,
						),
					});
				}
				const exportedRelationships: ArchiveRelationship[] = [];
				for (const relationship of data.relationships) {
					const propertiesSchema = context.relationshipSchema(
						relationship.relationshipSchemaSlug,
						pluginIdForKey(relationship.relationshipSchemaPluginKey),
					)?.propertiesSchema;
					if (!propertiesSchema) {
						return yield* archiveError(
							"invalid_entry",
							`Backup references unavailable relationship schema '${relationship.relationshipSchemaSlug}'`,
						);
					}
					exportedRelationships.push({
						...relationship,
						properties: yield* transformProperties(
							relationship.properties,
							propertiesSchema,
							`/relationships/${relationship.id}/properties`,
						),
					});
				}
				let eventCount = 0;
				const eventsHash = new IncrementalSha256();
				if (includeEvents) {
					yield* fs.writeFile(eventsPath, new Uint8Array(0));
				}
				if (includeEvents) {
					yield* eachEventPage(userId, pluginKeyById, transientEvidenceSchemas(context), (page) =>
						Effect.gen(function* () {
							const pageLocators = new Map<string, ManagedAssetLocator>();
							collectManagedAssetLocatorsInto(
								page.records.flatMap((event) => {
									const propertiesSchema = eventPropertiesSchema(event, page);
									return propertiesSchema
										? [{ propertiesSchema, properties: event.properties }]
										: [];
								}),
								pageLocators,
							);
							const pageAssets = yield* uploads.verifyManagedAssetOwnership(
								userId,
								sortedManagedAssetLocators(pageLocators),
							);
							for (const asset of pageAssets) {
								if (!managedAssets.some((existing) => existing.sha256 === asset.sha256)) {
									managedAssets.push(asset);
									if (managedAssets.length + 13 > ARCHIVE_LIMITS.maxEntryCount) {
										return yield* archiveError(
											"entry_count_exceeded",
											"Backup asset entry limit exceeded",
										);
									}
								}
							}
							const pageArchiveLocators = new Map(
								pageAssets.map((asset) => [
									managedAssetLocatorKey({ key: asset.key, type: asset.provider }),
									rewriteAssetLocatorForArchive(
										{ key: asset.key, type: asset.provider },
										asset.sha256,
									),
								]),
							);
							const eventRecords: ArchiveEvent[] = [];
							for (const event of page.records) {
								const propertiesSchema = eventPropertiesSchema(event, page);
								if (!propertiesSchema) {
									return yield* archiveError(
										"invalid_entry",
										`Backup references unavailable event schema '${event.eventSchemaSlug}'`,
									);
								}
								eventRecords.push({
									...event,
									properties: yield* transformProperties(
										event.properties,
										propertiesSchema,
										`/events/${event.id}/properties`,
										pageArchiveLocators,
									),
								});
							}
							const payload = yield* Effect.try({
								try: () =>
									concatEncoded(
										encodeNdjson(eventRecords, ARCHIVE_CODECS["events.ndjson"], "events.ndjson"),
									),
								catch: (error) =>
									error instanceof BackupArchiveError
										? error
										: archiveError("invalid_entry", "Event encoding failed", "events.ndjson"),
							});
							eventCount += eventRecords.length;
							eventsHash.update(payload);
							if (eventsHash.bytes > ARCHIVE_LIMITS.maxEntryBytes) {
								return yield* archiveEntryTooLarge(
									"events.ndjson",
									eventsHash.bytes,
									ARCHIVE_LIMITS.maxEntryBytes,
								);
							}
							return yield* fs.writeFile(eventsPath, payload, { flag: "a" });
						}),
					);
				}
				const exportedInstallations: ArchiveInstallation[] = [];
				for (const state of data.installations) {
					const plugin = pluginByKey.get(state.packageKey);
					if (!plugin) {
						return yield* archiveError(
							"invalid_entry",
							"Backup references unavailable plugin installation",
						);
					}
					const userSettings = plugin.userSettingsSchema
						? yield* transformProperties(
								state.userSettings,
								plugin.userSettingsSchema,
								`/installations/${escapePointer(state.packageKey)}/userSettings`,
							)
						: state.userSettings;
					if (plugin.scope === "system") {
						exportedInstallations.push({
							...state,
							config: {},
							userSettings,
							configuredSecretPaths: [],
						});
						continue;
					}
					const configPath = `/installations/${escapePointer(state.packageKey)}/config`;
					const config = yield* transformProperties(state.config, plugin.configSchema, configPath);
					exportedInstallations.push({
						...state,
						config,
						userSettings,
						configuredSecretPaths: redactions
							.filter((path) => path.startsWith(`${configPath}/`))
							.map((path) => path.slice(configPath.length)),
					});
				}
				const restoredIntegrations: ArchiveIntegration[] = [];
				for (const integration of data.integrations) {
					const plugin =
						integration.packageKey === null ? undefined : pluginByKey.get(integration.packageKey);
					const settingsSchema = resolveIntegrationSettingsSchema(
						integration,
						plugin?.integrationProviders,
					);
					if (!settingsSchema) {
						return yield* archiveError(
							"invalid_entry",
							"Backup references unavailable integration provider",
						);
					}
					restoredIntegrations.push({
						...integration,
						providerSpecifics: yield* transformProperties(
							integration.providerSpecifics,
							settingsSchema,
							`/integrations/${integration.id}/providerSpecifics`,
						),
						configuredSecretPaths: redactions
							.filter((path) =>
								path.startsWith(`/integrations/${integration.id}/providerSpecifics/`),
							)
							.map((path) =>
								path.slice(`/integrations/${integration.id}/providerSpecifics`.length),
							),
					});
				}
				const notificationSubscriptions: ArchiveNotificationSubscription[] = [];
				for (const subscription of data.notificationSubscriptions) {
					const propertiesSchema = yield* requireNotificationMetadataSchema(
						subscription,
						getSignalSchema(subscription)?.propertiesSchema,
					);
					notificationSubscriptions.push({
						...subscription,
						metadata:
							propertiesSchema && isJsonObject(subscription.metadata)
								? yield* transformProperties(
										subscription.metadata,
										propertiesSchema,
										`/notification-subscriptions/${subscription.signalSchemaSlug}/metadata`,
									)
								: subscription.metadata,
					});
				}
				const exportedViews: ArchiveSavedView[] = [];
				for (const view of data.savedViews) {
					if (view.kind === "custom" && view.renderer.kind === "plugin") {
						const page = pluginByKey.get(view.renderer.pluginKey)?.client?.exports?.[
							view.renderer.exportName
						];
						exportedViews.push(
							page?.kind === "page"
								? {
										...view,
										settings: yield* transformProperties(
											view.settings,
											page.settingsSchema,
											`/saved-views/${view.id}/settings`,
										),
									}
								: view,
						);
					} else {
						exportedViews.push(view);
					}
				}
				const records = {
					entityDependencies,
					profile: data.profile,
					reminders: data.reminders,
					notificationSubscriptions,
					savedViews: exportedViews,
					entities: exportedEntities,
					foldValues: data.foldValues,
					integrations: restoredIntegrations,
					privatePlugins: data.privatePlugins,
					relationships: exportedRelationships,
					installations: exportedInstallations,
					calendarSourceOverrides: data.calendarSourceOverrides,
					publications: yield* Effect.forEach(data.publications, (publication) =>
						Effect.gen(function* () {
							const definition = {
								...publication.definition,
								arguments: yield* Schema.decodeUnknownEffect(
									Schema.Record(Schema.String, JsonValue),
								)(
									yield* rewritePublicationAssets(
										publication.definition.arguments,
										archiveLocators,
									),
								),
							};
							const snapshot = publication.snapshot
								? {
										...publication.snapshot,
										result: yield* Schema.decodeUnknownEffect(RyotQLResponse)(
											yield* rewritePublicationAssets(publication.snapshot.result, archiveLocators),
										),
										settings: yield* Schema.decodeUnknownEffect(
											Schema.Record(Schema.String, JsonValue),
										)(
											yield* rewritePublicationAssets(
												publication.snapshot.settings,
												archiveLocators,
											),
										),
										arguments: yield* Schema.decodeUnknownEffect(
											Schema.Record(Schema.String, JsonValue),
										)(
											yield* rewritePublicationAssets(
												publication.snapshot.arguments,
												archiveLocators,
											),
										),
									}
								: null;
							return { ...publication, snapshot, definition };
						}),
					),
				} satisfies ArchiveRecords;
				const referencedPluginKeys = collectReferencedPluginKeys(records);
				const requiredPlugins = context.installedPlugins
					.filter(
						(plugin) =>
							plugin.scope === "system" && referencedPluginKeys.has(pluginPackageKey(plugin)),
					)
					.map(({ version, manifest, packageId, contentHash }) => ({
						version,
						packageId,
						contentHash,
						definitionContract: archivePluginDefinitionContract(manifest),
					}));
				return {
					records,
					managedAssets,
					requiredPlugins,
					hasRecords: data.hasRecords,
					nextCursors: data.nextCursors,
					redactions: [...new Set(redactions)].sort(),
					events: { path: eventsPath, count: eventCount, ...eventsHash.digest() },
				};
			});

			const prepareExportSnapshot = Effect.fn("BackupExportSnapshot.prepareExportSnapshot")(
				function* (userId: UserId, eventsPath: string, runId: BackupRunId) {
					yield* exportRepository.assertMetadataBounds(
						userId,
						ARCHIVE_LIMITS.maxMetadataEntryBytes,
					);
					const definitions = yield* definitionRepository.getUserSnapshot(userId, { listed: true });
					const context = yield* readExportContext(userId, definitions);
					const declarations: BackupPropertyReferenceDeclaration[] = [];
					const declare = (
						kind: BackupPropertyReferenceDeclaration["kind"],
						slug: string,
						pluginId: null | string,
						propertiesSchema: PropertySchema<unknown>,
						entitySchemaSlug: null | string = null,
						entitySchemaPluginId: null | string = null,
					) => {
						const paths = eventEntityReferencePaths(propertiesSchema);
						if (paths.length > 0) {
							declarations.push({
								kind,
								slug,
								paths,
								pluginId,
								entitySchemaSlug,
								entitySchemaPluginId,
							});
						}
					};
					for (const snapshot of context.definitionSnapshots) {
						for (const entity of Object.values(snapshot.entitySchemas)) {
							declare("entity", entity.slug, entity.pluginId, entity.propertiesSchema);
							for (const event of Object.values(entity.eventSchemas)) {
								declare(
									"event",
									event.slug,
									event.pluginId,
									event.propertiesSchema,
									entity.slug,
									entity.pluginId,
								);
							}
						}
						for (const relationship of Object.values(snapshot.relationshipSchemas)) {
							declare(
								"relationship",
								relationship.slug,
								relationship.pluginId,
								relationship.propertiesSchema,
							);
						}
						for (const signal of Object.values(snapshot.signalSchemas)) {
							declare("signal", signal.slug, signal.pluginId, signal.propertiesSchema);
						}
					}
					for (const plugin of context.installedPlugins) {
						for (const integration of plugin.integrationProviders) {
							declare("integration", integration.slug, plugin.id, integration.settingsSchema);
						}
						if (plugin.userSettingsSchema) {
							declare("user-settings", "", plugin.id, plugin.userSettingsSchema);
						}
						for (const [name, page] of Object.entries(plugin.client?.exports ?? {})) {
							if (page.kind === "page") {
								declare("view-settings", name, plugin.id, page.settingsSchema);
							}
						}
					}
					yield* exportRepository.discoverDependencies(runId, userId, declarations);
					const installationMetadata = yield* installations.listHydratedForUser(
						userId,
						pluginRecordLimit + 1,
					);
					if (installationMetadata.length > pluginRecordLimit) {
						return yield* archiveError(
							"count_mismatch",
							"Installation metadata limit exceeded",
							"installations.ndjson",
						);
					}
					for (const state of installationMetadata) {
						const plugin = context.installedPlugins.find(({ id }) => id === state.pluginId);
						if (!plugin) {
							continue;
						}
						const propertyRecords: BackupPropertyRecord[] = [];
						if (plugin.scope !== "system") {
							propertyRecords.push({
								properties: state.config,
								propertiesSchema: plugin.configSchema,
							});
						}
						if (plugin.userSettingsSchema) {
							propertyRecords.push({
								properties: state.userSettings,
								propertiesSchema: plugin.userSettingsSchema,
							});
						}
						yield* exportRepository.addDependencyIds(
							runId,
							collectEmbeddedEntityIds(propertyRecords),
						);
					}
					let publicationAfter: undefined | PublicationId;
					let hasPublications = true;
					while (hasPublications) {
						const rows = yield* exportRepository.listPublications(userId, {
							limit: 1,
							afterId: publicationAfter,
						});
						hasPublications = rows.length > 0;
						for (const row of rows) {
							const document =
								row.snapshot?.document ??
								(row.definition.page.kind === "plugin-route"
									? livePublicationDocument(row.definition, context)
									: null);
							if (document?.parameters) {
								yield* exportRepository.addDependencyIds(
									runId,
									collectEmbeddedEntityIds([
										{ properties: row.definition.arguments, propertiesSchema: document.parameters },
										...(row.snapshot
											? [
													{
														properties: row.snapshot.arguments,
														propertiesSchema: document.parameters,
													},
												]
											: []),
									]),
								);
							}
							publicationAfter = row.id;
						}
					}
					while ((yield* exportRepository.discoverSnapshotDependencies(runId, declarations)) > 0) {}
					let totalBytes = 0;
					const spool = <A, I>(path: StreamedSectionPath, codec: Schema.Codec<A, I>) => {
						const hash = new IncrementalSha256();
						const filePath = `${eventsPath}.${path}`;
						let count = 0;
						const append = Effect.fnUntraced(function* (records: ReadonlyArray<A>) {
							for (const record of records) {
								const chunk = yield* Effect.try({
									try: () => encodeArchiveJsonLine(codec, record, path),
									catch: (error) =>
										error instanceof BackupArchiveError
											? error
											: archiveError("invalid_entry", "Record encoding failed", path),
								});
								hash.update(chunk);
								count += 1;
								if (hash.bytes > ARCHIVE_LIMITS.maxEntryBytes) {
									return yield* archiveEntryTooLarge(
										path,
										hash.bytes,
										ARCHIVE_LIMITS.maxEntryBytes,
									);
								}
								totalBytes += chunk.byteLength;
								if (totalBytes > ARCHIVE_LIMITS.maxTotalUncompressedBytes) {
									return yield* archiveError(
										"total_size_exceeded",
										"Backup streamed data limit exceeded",
										path,
									);
								}
								yield* fs.writeFile(filePath, chunk, { flag: "a" });
							}
							return yield* Effect.void;
						});
						return {
							append,
							path: filePath,
							summary: () => ({ path, count, ...hash.digest(), filePath }),
						};
					};
					const spools = {
						assistant: spool("assistant.ndjson", ArchiveAssistantRecord),
						entities: spool("entities.ndjson", ARCHIVE_CODECS["entities.ndjson"]),
						trackers: spool("trackers.ndjson", ARCHIVE_CODECS["trackers.ndjson"]),
						reminders: spool("reminders.ndjson", ARCHIVE_CODECS["reminders.ndjson"]),
						foldValues: spool("fold-values.ndjson", ARCHIVE_CODECS["fold-values.ndjson"]),
						savedViews: spool("saved-views.ndjson", ARCHIVE_CODECS["saved-views.ndjson"]),
						integrations: spool("integrations.ndjson", ARCHIVE_CODECS["integrations.ndjson"]),
						publications: spool("publications.ndjson", ARCHIVE_CODECS["publications.ndjson"]),
						relationships: spool("relationships.ndjson", ARCHIVE_CODECS["relationships.ndjson"]),
						pluginWorkspaces: spool(
							"plugin-workspaces.ndjson",
							ARCHIVE_CODECS["plugin-workspaces.ndjson"],
						),
						entityDependencies: spool(
							"entity-dependencies.ndjson",
							ARCHIVE_CODECS["entity-dependencies.ndjson"],
						),
						calendarSourceOverrides: spool(
							"calendar-source-overrides.ndjson",
							ARCHIVE_CODECS["calendar-source-overrides.ndjson"],
						),
						notificationSubscriptions: spool(
							"notification-subscriptions.ndjson",
							ARCHIVE_CODECS["notification-subscriptions.ndjson"],
						),
					};
					for (const section of Object.values(spools)) {
						yield* fs.writeFile(section.path, new Uint8Array(0));
					}
					let cursors = emptyCursors();
					let first = true;
					let metadata: undefined | ArchiveMetadata;
					const assetsBySha = new Map<
						string,
						Effect.Success<ReturnType<typeof uploads.verifyManagedAssetOwnership>>[number]
					>();
					const requiredByPackage = new Map<
						string,
						Effect.Success<ReturnType<typeof prepareExportPage>>["requiredPlugins"][number]
					>();
					const redactions = new Set<string>();
					let redactionBytes = 0;
					const blobsByHash = new Map<
						string,
						ArchiveBlobManifest & { readonly filePath: string }
					>();
					const retainBlob = Effect.fnUntraced(function* (contents: Uint8Array) {
						const sha256 = sha256Hex(contents);
						if (!blobsByHash.has(sha256)) {
							if (
								blobsByHash.size + assetsBySha.size + ARCHIVE_SECTION_PATHS.length + 1 >=
								ARCHIVE_LIMITS.maxEntryCount
							) {
								return yield* archiveError(
									"entry_count_exceeded",
									"Backup binary entry limit exceeded",
								);
							}
							const filePath = `${eventsPath}.blob-${sha256}`;
							yield* fs.writeFile(filePath, contents);
							blobsByHash.set(sha256, {
								sha256,
								filePath,
								path: `blobs/${sha256}`,
								size: contents.byteLength,
								contentType: "application/octet-stream",
							});
						}
						return { sha256, size: contents.byteLength };
					});
					const retainArtifact = Effect.fnUntraced(function* (artifact: ClientArtifact) {
						for (const file of artifact.files) {
							yield* retainBlob(file.contents);
						}
						return yield* Effect.void;
					});
					const retainSummary = Effect.fnUntraced(function* (
						page: Effect.Success<ReturnType<typeof prepareExportPage>>,
					) {
						for (const publication of page.records.publications) {
							if (publication.snapshot) {
								for (const artifact of publication.snapshot.composition.artifacts) {
									yield* retainArtifact(yield* pageArtifacts.loadClientArtifact(artifact.hash));
								}
							}
						}
						for (const asset of page.managedAssets) {
							const previous = assetsBySha.get(asset.sha256);
							if (
								previous &&
								(previous.size !== asset.size || previous.contentType !== asset.contentType)
							) {
								return yield* archiveError(
									"invalid_entry",
									"Backup asset metadata is inconsistent",
								);
							}
							assetsBySha.set(asset.sha256, asset);
							if (assetsBySha.size + ARCHIVE_SECTION_PATHS.length > ARCHIVE_LIMITS.maxEntryCount) {
								return yield* archiveError(
									"entry_count_exceeded",
									"Backup asset entry limit exceeded",
								);
							}
						}
						for (const plugin of page.requiredPlugins) {
							requiredByPackage.set(plugin.packageId, plugin);
						}
						for (const pointer of page.redactions) {
							if (!redactions.has(pointer)) {
								redactions.add(pointer);
								redactionBytes += utf8ByteLength(pointer) + 4;
								if (redactionBytes > ARCHIVE_LIMITS.maxMetadataEntryBytes) {
									return yield* archiveEntryTooLarge(
										"manifest.json",
										redactionBytes,
										ARCHIVE_LIMITS.maxMetadataEntryBytes,
									);
								}
							}
						}
						return yield* Effect.void;
					});
					let hasRecords = true;
					while (hasRecords) {
						const page = yield* prepareExportPage(
							userId,
							eventsPath,
							runId,
							cursors,
							first,
							false,
							context,
						);
						if (first) {
							metadata = {
								profile: page.records.profile,
								installations: page.records.installations,
								privatePlugins: page.records.privatePlugins,
							};
						}
						yield* spools.entities.append(page.records.entities);
						yield* spools.entityDependencies.append(page.records.entityDependencies);
						yield* spools.relationships.append(page.records.relationships);
						yield* spools.savedViews.append(page.records.savedViews);
						yield* spools.integrations.append(page.records.integrations);
						yield* spools.reminders.append(page.records.reminders);
						yield* spools.publications.append(page.records.publications);
						yield* spools.foldValues.append(page.records.foldValues);
						yield* spools.calendarSourceOverrides.append(page.records.calendarSourceOverrides);
						yield* spools.notificationSubscriptions.append(page.records.notificationSubscriptions);
						yield* retainSummary(page);
						cursors = page.nextCursors;
						hasRecords = page.hasRecords;
						first = false;
					}
					const eventPage = yield* prepareExportPage(
						userId,
						eventsPath,
						runId,
						cursors,
						false,
						true,
						context,
					);
					yield* retainSummary(eventPage);

					if (!metadata) {
						return yield* archiveError("invalid_entry", "Backup metadata is unavailable");
					}
					let afterNote = "";
					for (;;) {
						const rows = yield* applications.exportNotes(userId, afterNote);
						const last = rows.at(-1);
						if (!last) {
							break;
						}
						yield* spools.trackers.append(
							rows.map(
								({ scope, title, target, fields, answers, revision, followUp, occurredAt }) => ({
									scope,
									title,
									target,
									fields,
									answers,
									followUp,
									revision,
									kind: "note" as const,
									id: scope + "|" + target,
									occurredAt: occurredAt.toISOString(),
								}),
							),
						);
						afterNote = last.scope + "|" + last.target;
					}
					if (metadata.profile.application) {
						const trackerDefinitions = yield* applications.list(userId);
						for (const definition of trackerDefinitions) {
							yield* spools.trackers.append([{ kind: "definition", ...definition }]);
						}
						let cursor = "";
						for (;;) {
							const items = yield* applications.exportItems(userId, cursor);
							const last = items.at(-1);
							if (!last) {
								break;
							}
							yield* spools.trackers.append(
								items.map((item) => ({
									id: item.id,
									name: item.name,
									kind: "item" as const,
									revision: item.revision,
									itemTypeId: item.itemTypeId,
								})),
							);
							cursor = last.id;
						}
						cursor = "";
						for (;;) {
							const entries = yield* applications.exportEntries(userId, cursor);
							const last = entries.at(-1);
							if (!last) {
								break;
							}
							for (const { localDate, ...entry } of entries) {
								const photos = yield* Effect.forEach(photoIds(entry.answers), (id) =>
									Effect.gen(function* () {
										const row = yield* applications.getPhoto(userId, id);
										if (!row || row.entryId !== entry.id) {
											return yield* archiveError("invalid_entry", "Missing journal photo");
										}
										const original = yield* retainBlob(Buffer.from(row.original, "base64"));
										const thumbnail = yield* retainBlob(Buffer.from(row.thumbnail, "base64"));
										return {
											id,
											mime: row.mime,
											original: original.sha256,
											thumbnail: thumbnail.sha256,
										};
									}),
								);
								yield* spools.trackers.append([
									{
										...entry,
										photos,
										kind: "entry",
										...(localDate ? { localDate } : {}),
										createdAt: entry.createdAt.toISOString(),
										occurredAt: entry.occurredAt.toISOString(),
									},
								]);
							}
							cursor = last.id;
						}
					}
					const activeSourceHashes = new Map(
						metadata.privatePlugins.map((plugin) => [plugin.key, pluginSourceHash(plugin.source)]),
					);
					let afterWorkspace: string | undefined;
					let hasMoreWorkspaces = true;
					while (hasMoreWorkspaces) {
						const rows = yield* exportRepository.listPluginDrafts(userId, afterWorkspace);
						hasMoreWorkspaces = rows.length > 0;
						for (const row of rows) {
							const packageKey = pluginPackageKey({ scope: "user", packageId: row.packageId });
							const files: ArchivePluginDraft["files"] =
								activeSourceHashes.get(packageKey) === row.draftSourceHash
									? "active-source"
									: yield* Effect.forEach(
											yield* exportRepository.listPluginDraftFiles(row.pluginId),
											({ path, contents }) =>
												Effect.map(retainBlob(new Uint8Array(contents)), (blob) => ({
													...blob,
													path,
												})),
										);
							yield* spools.pluginWorkspaces.append([{ files, packageKey, origin: row.origin }]);
							afterWorkspace = row.pluginId;
						}
					}
					let afterAssistantConversation: string | undefined;
					let assistantHasMore = true;
					while (assistantHasMore) {
						const rows = yield* exportRepository.listAssistantConversations(
							userId,
							afterAssistantConversation,
						);
						assistantHasMore = rows.length > 0;
						for (const row of rows) {
							const { userId: _userId, ...data } = row;
							const record = yield* Schema.decodeEffect(ArchiveAssistantRecord)({
								kind: "conversation",
								...data,
								createdAt: row.createdAt.toISOString(),
								updatedAt: row.updatedAt.toISOString(),
							});
							yield* spools.assistant.append([record]);
							afterAssistantConversation = row.id;
						}
					}
					let afterAssistantTurn: string | undefined;
					assistantHasMore = true;
					while (assistantHasMore) {
						const rows = yield* exportRepository.listAssistantTurns(userId, afterAssistantTurn);
						assistantHasMore = rows.length > 0;
						for (const row of rows) {
							const { userId: _userId, ...data } = row;
							const record = yield* Schema.decodeEffect(ArchiveAssistantRecord)({
								kind: "turn",
								...data,
								createdAt: row.createdAt.toISOString(),
								completedAt: row.completedAt?.toISOString() ?? null,
							});
							yield* spools.assistant.append([record]);
							afterAssistantTurn = row.id;
						}
					}
					let afterAssistantToolCall: string | undefined;
					assistantHasMore = true;
					while (assistantHasMore) {
						const rows = yield* exportRepository.listAssistantToolCalls(
							userId,
							afterAssistantToolCall,
						);
						assistantHasMore = rows.length > 0;
						for (const row of rows) {
							const { userId: _userId, ...data } = row;
							const record = yield* Schema.decodeEffect(ArchiveAssistantRecord)({
								kind: "call",
								...data,
								createdAt: row.createdAt.toISOString(),
								decidedAt: row.decidedAt?.toISOString() ?? null,
								completedAt: row.completedAt?.toISOString() ?? null,
							});
							yield* spools.assistant.append([record]);
							afterAssistantToolCall = row.id;
						}
					}
					let afterAssistantMessage: string | undefined;
					assistantHasMore = true;
					while (assistantHasMore) {
						const rows = yield* exportRepository.listAssistantMessages(
							userId,
							afterAssistantMessage,
						);
						assistantHasMore = rows.length > 0;
						for (const row of rows) {
							const { userId: _userId, ...data } = row;
							const record = yield* Schema.decodeEffect(ArchiveAssistantRecord)({
								kind: "message",
								...data,
								createdAt: row.createdAt.toISOString(),
							});
							yield* spools.assistant.append([record]);
							afterAssistantMessage = row.id;
						}
					}
					let afterAssistantOutput: string | undefined;
					assistantHasMore = true;
					while (assistantHasMore) {
						const rows = yield* exportRepository.listAssistantOutputs(userId, afterAssistantOutput);
						assistantHasMore = rows.length > 0;
						for (const row of rows) {
							const { userId: _userId, ...data } = row;
							const record = yield* Schema.decodeEffect(ArchiveAssistantRecord)({
								kind: "output",
								...data,
								createdAt: row.createdAt.toISOString(),
							});
							yield* spools.assistant.append([record]);
							afterAssistantOutput = row.id;
						}
					}
					const assistantProvider = yield* exportRepository.readAssistantProvider(userId);
					if (assistantProvider) {
						yield* spools.assistant.append([
							{
								...assistantProvider,
								id: "provider",
								kind: "provider",
								createdAt: assistantProvider.createdAt.toISOString(),
								updatedAt: assistantProvider.updatedAt.toISOString(),
							},
						]);
						if (assistantProvider.hasApiKey) {
							redactions.add("/assistant/provider/apiKey");
						}
					}
					const sections = Object.values(spools).map((section) => section.summary());
					return {
						records: metadata,
						blobs: [...blobsByHash.values()],
						redactions: [...redactions].sort(),
						managedAssets: [...assetsBySha.values()],
						requiredPlugins: [...requiredByPackage.values()],
						sections: [
							...sections,
							{
								...eventPage.events,
								path: "events.ndjson" as const,
								filePath: eventPage.events.path,
							},
						],
					};
				},
			);

			return { prepareExportSnapshot };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(
			Layer.mergeAll(
				ApplicationsRepository.layer,
				BackupExportRepository.layer,
				BackupStaging.layer,
				ClientArtifactsRepository.layer,
			),
		),
	);
}
