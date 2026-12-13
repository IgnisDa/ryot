import { unknownToMessage } from "@ryot-io/contract/errors";
import type { AssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import { BackupBadRequest } from "@ryot-io/contract/modules/backups/schemas";
import { INTEGRATION_LIMITS } from "@ryot-io/contract/modules/integrations/schemas";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { pluginManifestCompatibility } from "@ryot-io/contract/modules/plugins/manifest-upgrade";
import {
	builtinSavedViewReference,
	definitionKey,
	definitionOwner,
	identityTupleKey,
	pluginPackageKey,
} from "@ryot-io/contract/modules/plugins/references";
import type { PluginInstallationIncompatibilityReason } from "@ryot-io/contract/modules/plugins/schemas";
import { resolvePluginUserSettings } from "@ryot-io/contract/modules/plugins/user-settings";
import { bindPublicationArguments } from "@ryot-io/contract/modules/publications/bindings";
import { RyotQLResponse } from "@ryot-io/contract/modules/ryotql/language";
import {
	EntityBrowserSavedViewSettings,
	type SavedViewRenderer,
} from "@ryot-io/contract/modules/saved-views/schemas";
import {
	AssistantConversationId,
	AssistantMessageId,
	AssistantToolCallId,
	AssistantTurnId,
	type BackupRunId,
	EntityId,
	EntitySchemaSlug,
	EventSchemaSlug,
	IntegrationWebhookToken,
	PluginId,
	RelationshipId,
	RelationshipSchemaSlug,
	SavedViewId,
	SignalSchemaSlug,
	type UserId,
} from "@ryot-io/contract/schema/brands";
import { isJsonObject, JsonValue } from "@ryot-io/contract/schema/json";
import type {
	AppPropertyDefinition,
	PropertySchema,
} from "@ryot-io/contract/schema/property-schema";
import { parsePropertyValues } from "@ryot-io/contract/schema/property-values";
import type { AgentToolResult } from "@ryot-io/contract/schema/tool-result";
import { deriveSavedViewQueries } from "@ryot-io/definitions/saved-view-queries";
import {
	isEntityBrowserRenderer,
	validateSavedViewDefinition,
} from "@ryot-io/definitions/saved-views";
import {
	buildDefinitionSnapshot,
	type DefinitionSnapshot,
	definitionSourceFromSnapshot,
} from "@ryot-io/definitions/snapshot";
import { mergeManifestDefinitions } from "@ryot-io/definitions/source";
import type { ClientArtifact } from "@ryot-io/plugin-client-contract";
import { PAGE_BUDGET_BYTES } from "@ryot-io/ryotql/paging";
import { sha256Base64Url, sha256Hex } from "@ryot-io/ts-utils/crypto";
import { encodeUnknownJson, jsonValueEquals, stableStringify } from "@ryot-io/ts-utils/json";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
import { Context, DateTime, Effect, Layer, Option, Result, Schema, Stream } from "effect";
import { SecureRandom } from "effect/crypto";

import { ManagedAssetReferenceLocker } from "#lib/domain/managed-asset-writes";
import { AuthRepository } from "#modules/accounts/auth/repository";
import { validPhoto } from "#modules/applications/journal-photos";
import { ApplicationsRepository } from "#modules/applications/repository";
import {
	photoIds,
	validAnswers,
	validDesign,
	validFields,
	validLocalDate,
} from "#modules/applications/tracker-values";
import { AssistantProviderRepository } from "#modules/assistant/provider-repository";
import { AssistantRepository } from "#modules/assistant/repository";
import { AutomationsRepository } from "#modules/automations/repository";
import { CalendarSourcesRepository } from "#modules/calendar-sources/repository";
import {
	type DataReferenceError,
	rewriteManagedAssetLocators,
	rewritePropertyReferences,
} from "#modules/data-records/references";
import { FoldMarks } from "#modules/derived-values/marks";
import { TranslationsRepository } from "#modules/entities/localization/repository";
import {
	EntitiesRepository,
	type InsertEntityInput,
	type PortableEntityRecord,
} from "#modules/entities/repository";
import { EventGroupConstraints } from "#modules/events/event-group-constraints";
import {
	type EventPropertyReference,
	eventPropertyReferences,
} from "#modules/events/event-references";
import { EventsRepository, RESTORE_EVENT_BATCH_SIZE } from "#modules/events/repository";
import { IntegrationsRepository } from "#modules/integrations/repository";
import {
	isIntegrationSettingsTooLarge,
	resolveIntegrationSettingsSchema,
} from "#modules/integrations/settings-schema";
import { AccountAdmission } from "#modules/mutations/account-admission";
import { ClientArtifactsRepository } from "#modules/pages/bundles/repository";
import { validateRestoredProperties } from "#modules/plugins/configuration/revisions";
import { PluginInstallationRepository } from "#modules/plugins/installations/repository";
import { PluginRepository } from "#modules/plugins/packages/repository";
import { validateAdditiveSchemaEvolution } from "#modules/plugins/packages/schema-evolution";
import type { StoredPlugin } from "#modules/plugins/packages/types";
import {
	isPluginUserSettingsTooLarge,
	pluginUserSettingsTooLargeMessage,
} from "#modules/plugins/preferences/user-settings-size";
import { reservedPluginPublisherSet } from "#modules/plugins/publishers/service";
import { publishedPluginDocument } from "#modules/publications/query-document";
import { PublicationsRepository } from "#modules/publications/repository";
import { RelationshipsRepository } from "#modules/relationships/repository";
import { RemindersRepository } from "#modules/reminders/repository";
import { SavedViewsRepository } from "#modules/saved-views/repository";
import { ServerRelease } from "#platform/build-info";
import { DatabaseSession } from "#platform/db/session";
import type { reminder } from "#schema/tables/reminders";
import type { entityTranslation } from "#schema/tables/translations";

import type { ValidatedArchiveBinary } from "../archive/archive";
import { archiveError } from "../archive/error";
import {
	collectReferencedPluginKeys,
	importQueryPluginReferences,
	importRendererSettings,
	restoredDisplayText,
	rewriteEventReferences,
	rewriteRelationshipReferences,
} from "../archive/references";
import {
	ArchiveCalendarSourceOverride,
	ArchiveEntityDependency,
	type ArchiveEntitySnapshot,
	ArchiveEvent,
	ArchiveFoldValue,
	type ArchiveInstallation,
	ArchiveIntegration,
	ArchiveNotificationSubscription,
	archivePluginDefinitionContract,
	ArchivePluginDraft,
	ArchivePublication,
	type ArchiveRecords,
	ArchiveRelationship,
	ArchiveReminder,
	ArchiveRequiredPlugin,
	ArchiveSavedView,
	type ArchiveSavedViewReference,
	ArchiveTrackerRecord,
	ArchiveUserEntity,
	decodeArchiveJsonObject,
} from "../archive/schemas";
import {
	type ArchiveMetadata,
	type ArchiveSectionReader,
	type ArchiveSections,
	STREAMED_SECTION_PATHS,
	type StreamedSectionPath,
} from "../archive/sections";
import { ArchiveAssistantRecord, assistantArchiveId, assistantReferences } from "../assistant";
import { readArchivedWorkspace } from "../plugin-drafts";
import {
	checkPublishedComposition,
	importPublicationComposition,
	kernelPublicationDocument,
	publicationArguments,
	readPublicationComposition,
	rewritePublicationAssets,
} from "../publications";
import { importSavedArguments, savedArgumentSources } from "../saved-arguments";
import { BACKUP_STAGE_BATCH_SIZE, BACKUP_STAGE_PAGE_BYTES, BackupStaging } from "../staging";

export class RequiredBackupPluginUnavailable extends Schema.TaggedError<
	RequiredBackupPluginUnavailable,
	{ readonly brand: unique symbol }
>()("RequiredBackupPluginUnavailable", {
	requiredVersion: Schema.String,
	packageId: ArchiveRequiredPlugin.fields.packageId,
}) {}

const archiveReferenceError = (error: DataReferenceError) =>
	archiveError(error.code, error.message);

const assetForbidden = () => new BackupBadRequest({ reason: { code: "asset-forbidden" } });

const unavailable = (plugin: ArchiveRequiredPlugin) =>
	new RequiredBackupPluginUnavailable({
		packageId: plugin.packageId,
		requiredVersion: plugin.version,
	});

const archivedManifest = (target: StoredPlugin, plugin: ArchiveRequiredPlugin) => ({
	...target.manifest,
	...plugin.definitionContract,
});

const notSystemOwned =
	(systemIds: ReadonlySet<string>) =>
	({ pluginId }: { readonly pluginId: null | string }) =>
		pluginId === null || !systemIds.has(pluginId);

const mappedPluginId = Effect.fn(function* (
	pluginIdByKey: ReadonlyMap<string, string>,
	key: null | string,
) {
	if (key === null) {
		return null;
	}
	const pluginId = pluginIdByKey.get(key);
	return (
		pluginId ??
		(yield* archiveError("invalid_entry", `Backup references unmapped plugin key '${key}'`))
	);
});

const mappedOwner = (pluginIdByKey: ReadonlyMap<string, string>, key: null | string) =>
	Effect.map(mappedPluginId(pluginIdByKey, key), definitionOwner);

export const resolveRequiredPluginIds = Effect.fn(function* (
	required: ReadonlyArray<ArchiveRequiredPlugin>,
	installedPlugins: ReadonlyArray<StoredPlugin>,
) {
	const installed = new Map(
		installedPlugins
			.filter((plugin) => plugin.scope === "system")
			.map((plugin) => [plugin.manifest.metadata.packageId, plugin]),
	);
	const pluginIdByKey = new Map<string, string>();
	for (const plugin of required) {
		const key = pluginPackageKey({ scope: "system", packageId: plugin.packageId });
		const target = installed.get(plugin.packageId);
		if (
			!target ||
			pluginIdByKey.has(key) ||
			(target.contentHash === plugin.contentHash &&
				!jsonValueEquals(
					plugin.definitionContract,
					archivePluginDefinitionContract(target.manifest),
				))
		) {
			return yield* unavailable(plugin);
		}
		yield* Effect.try({
			catch: () => unavailable(plugin),
			try: () =>
				buildDefinitionSnapshot(
					mergeManifestDefinitions(
						{
							savedViews: [],
							entitySchemas: [],
							signalSchemas: [],
							calendarSources: [],
							relationshipSchemas: [],
						},
						[{ id: target.id, manifest: archivedManifest(target, plugin) }],
					),
				),
		});
		yield* validateAdditiveSchemaEvolution(archivedManifest(target, plugin), target.manifest).pipe(
			Effect.mapError(() => unavailable(plugin)),
		);
		pluginIdByKey.set(key, target.id);
	}
	return pluginIdByKey;
});

const parseDate = (value: string) => new Date(value);

const decodePointerSegment = (value: string) => value.replaceAll("~1", "/").replaceAll("~0", "~");

const isRequiredSecretPath = (path: string, schema: PropertySchema<unknown>) => {
	const segments = path.startsWith("/") ? path.slice(1).split("/").map(decodePointerSegment) : [];
	let definition: undefined | AppPropertyDefinition<unknown> = segments[0]
		? schema.fields[segments[0]]
		: undefined;
	for (const segment of segments.slice(1)) {
		if (definition?.type === "object") {
			definition = definition.properties[segment];
		} else if (definition?.type === "array" && /^\d+$/.test(segment)) {
			definition = definition.items;
		} else {
			return false;
		}
	}
	return definition?.secret === true && definition.validation?.required === true;
};

export const resolveRestoredInstallationLifecycle = (
	state: Pick<
		ArchiveInstallation,
		| "hiddenIntent"
		| "healthReason"
		| "lifecycleIntent"
		| "configuredSecretPaths"
		| "incompatibilityReason"
	>,
	schema: PropertySchema<unknown>,
	redactedConfigNeedsConfiguration: boolean,
	incompatibility: null | PluginInstallationIncompatibilityReason,
) => {
	const incompatible = (
		incompatibilityReason: ArchiveInstallation["incompatibilityReason"],
		healthReason: null | string,
	) => ({
		healthReason,
		incompatibilityReason,
		isHidden: state.hiddenIntent,
		health: "incompatible" as const,
	});
	if (incompatibility === "package-identity-conflict") {
		return incompatible(
			incompatibility,
			"The package identity is reserved by an active system plugin",
		);
	}
	if (incompatibility !== null) {
		return incompatible(incompatibility, null);
	}
	if (state.lifecycleIntent === "incompatible") {
		return incompatible(state.incompatibilityReason, state.healthReason);
	}
	const missingRequiredSecret =
		state.lifecycleIntent === "needs-configuration" ||
		redactedConfigNeedsConfiguration ||
		state.configuredSecretPaths.some((path) => isRequiredSecretPath(path, schema));
	return {
		healthReason: null,
		incompatibilityReason: null,
		isHidden: missingRequiredSecret ? true : state.hiddenIntent,
		health: missingRequiredSecret ? ("needs-configuration" as const) : ("ready" as const),
	};
};

// A restored private plugin follows the rule the boot sweep applies to retained revisions. Its
// manifest has already decoded, so only the release it records remains to check.
const restoredPrivateIncompatibility = (
	systemIdentityConflict: boolean,
	manifest: PluginManifest,
	release: string,
) => {
	if (systemIdentityConflict) {
		return "package-identity-conflict" as const;
	}
	const compatibility = pluginManifestCompatibility(manifest, release);
	return compatibility.code === "compatible" ? null : compatibility.code;
};

export const resolveRestoredIntegrationDisabled = (
	integration: {
		readonly isDisabled: boolean;
		readonly configuredSecretPaths: ReadonlyArray<string>;
	},
	schema: PropertySchema<unknown>,
) =>
	integration.isDisabled ||
	Object.values(schema.fields).some(
		(definition) => definition.type === "string" && definition.format?.kind === "oauth-connection",
	) ||
	integration.configuredSecretPaths.some((path) => isRequiredSecretPath(path, schema));

const validateProperties = (
	properties: unknown,
	propertiesSchema: PropertySchema<unknown>,
	kind: string,
) =>
	parsePropertyValues({ kind, properties, propertiesSchema }).pipe(
		Effect.mapError((error) => archiveError("invalid_entry", error.message)),
	);

const emptyPluginUserSettingsSchema: PropertySchema<unknown> = {
	fields: {},
	unknownKeys: "strict",
};

type ArchivePropertyReference = {
	readonly id: string;
	readonly required: boolean;
	readonly kind: "event-id" | "entity-id" | "relationship-id";
};

const collectPropertyReferences = (properties: unknown, schema: PropertySchema<unknown>) => {
	const references: ArchivePropertyReference[] = [];
	const visit = (definition: AppPropertyDefinition<unknown>, value: unknown) => {
		if (
			definition.type === "string" &&
			definition.reference &&
			definition.reference.kind !== "entity-source" &&
			typeof value === "string"
		) {
			references.push({
				id: value,
				kind: definition.reference.kind,
				required: definition.reference.required === true,
			});
			return;
		}
		if (definition.type === "object" && isObjectRecord(value)) {
			for (const [key, child] of Object.entries(definition.properties)) {
				visit(child, value[key]);
			}
			return;
		}
		if (definition.type === "array" && Array.isArray(value)) {
			for (const item of value) {
				visit(definition.items, item);
			}
		}
	};
	if (isObjectRecord(properties)) {
		for (const [key, definition] of Object.entries(schema.fields)) {
			visit(definition, properties[key]);
		}
	}
	return references;
};

const referenceNamespace = (kind: ArchivePropertyReference["kind"]) => {
	if (kind === "entity-id") {
		return "entity";
	}
	if (kind === "relationship-id") {
		return "relationship";
	}
	return "event";
};

const emptyArchiveRecords = (
	metadata: ArchiveMetadata,
	sectionRecords: Partial<
		Pick<
			ArchiveRecords,
			| "entities"
			| "reminders"
			| "savedViews"
			| "integrations"
			| "publications"
			| "relationships"
			| "entityDependencies"
			| "calendarSourceOverrides"
			| "notificationSubscriptions"
		>
	> = {},
): ArchiveRecords => ({
	...metadata,
	entities: [],
	reminders: [],
	foldValues: [],
	savedViews: [],
	integrations: [],
	publications: [],
	relationships: [],
	entityDependencies: [],
	calendarSourceOverrides: [],
	notificationSubscriptions: [],
	...sectionRecords,
});

const archiveSectionNamespaces = {
	"events.ndjson": "event",
	"entities.ndjson": "entity",
	"reminders.ndjson": "reminder",
	"assistant.ndjson": "assistant",
	"fold-values.ndjson": "fold-value",
	"saved-views.ndjson": "saved-view",
	"integrations.ndjson": "integration",
	"publications.ndjson": "publication",
	"trackers.ndjson": "personal-tracker",
	"relationships.ndjson": "relationship",
	"entity-dependencies.ndjson": "entity",
	"plugin-workspaces.ndjson": "plugin-workspace",
	"calendar-source-overrides.ndjson": "calendar",
	"notification-subscriptions.ndjson": "subscription",
} satisfies Record<StreamedSectionPath, string>;

const archiveSectionNamespace = (path: StreamedSectionPath) => archiveSectionNamespaces[path];

const sectionRecordId = (path: StreamedSectionPath, value: unknown) => {
	if (!isObjectRecord(value)) {
		return "";
	}
	if (path === "calendar-source-overrides.ndjson") {
		return JSON.stringify([value["pluginKey"], value["slug"]]);
	}
	if (path === "notification-subscriptions.ndjson") {
		return JSON.stringify([value["signalSchemaPluginKey"], value["signalSchemaSlug"]]);
	}
	if (path === "fold-values.ndjson") {
		return typeof value["entityId"] === "string" ? value["entityId"] : "";
	}
	if (path === "trackers.ndjson") {
		const order = ["definition", "item", "entry", "note"].indexOf(String(value["kind"]));
		return order + ":" + String(value["id"]);
	}
	if (path === "plugin-workspaces.ndjson") {
		return typeof value["packageKey"] === "string" ? value["packageKey"] : "";
	}
	return typeof value["id"] === "string" ? value["id"] : "";
};

// A fold value is the plugin's own, so anything in it could be an archived ID, alone or as part of a key.
const foldValueTokens = (value: unknown, tokens = new Set<string>()) => {
	if (typeof value === "string") {
		for (const token of value.split(":")) {
			tokens.add(token);
		}
	} else if (typeof value === "object" && value !== null) {
		for (const item of Object.values(value)) {
			foldValueTokens(item, tokens);
		}
	}
	return tokens;
};

const validateIntegrationSettings = (
	integration: ArchiveRecords["integrations"][number],
	properties: Record<string, unknown>,
	propertiesSchema: PropertySchema<unknown>,
) =>
	parsePropertyValues({
		properties,
		propertiesSchema,
		kind: "Integration settings",
		allowedMissingRequiredPaths: integration.configuredSecretPaths.map((path) =>
			path.slice(1).split("/").map(decodePointerSegment),
		),
	}).pipe(Effect.mapError((error) => archiveError("invalid_entry", error.message)));

export const resolveRestoredPluginUserSettings = Effect.fn(function* (
	userSettings: Record<string, unknown>,
	settingsSchema: undefined | PropertySchema<unknown>,
) {
	if (isPluginUserSettingsTooLarge(userSettings)) {
		return yield* archiveError("invalid_entry", pluginUserSettingsTooLargeMessage);
	}
	return yield* resolvePluginUserSettings(
		settingsSchema ?? emptyPluginUserSettingsSchema,
		userSettings,
	).pipe(Effect.mapError((error) => archiveError("invalid_entry", error.message)));
});

const bootstrapSchemaIdentity = (entitySchemaSlug: string, entitySchemaPluginId: null | string) =>
	JSON.stringify([entitySchemaSlug, entitySchemaPluginId]);

type TargetBootstrapEntity = Pick<
	PortableEntityRecord,
	"id" | "provider" | "externalId" | "entitySchemaSlug" | "entitySchemaPluginId"
>;
type ArchivedBootstrapEntity = Pick<
	ArchiveRecords["entities"][number],
	"id" | "provider" | "externalId" | "entitySchemaSlug" | "entitySchemaPluginKey"
>;

const isBootstrapEntity = (entity: {
	readonly provider: unknown;
	readonly externalId: null | string;
}) => entity.provider === null && entity.externalId === null;

export const resolveBootstrapEntityMappings = Effect.fn(function* (
	archived: ReadonlyArray<ArchivedBootstrapEntity>,
	target: ReadonlyArray<TargetBootstrapEntity>,
	pluginIdByKey: ReadonlyMap<string, string>,
) {
	const archivedByIdentity = new Map<string, Array<ArchivedBootstrapEntity>>();
	for (const entity of archived) {
		if (!isBootstrapEntity(entity)) {
			continue;
		}
		const entitySchemaPluginKey = entity.entitySchemaPluginKey;
		let entitySchemaPluginId: null | string = null;
		if (entitySchemaPluginKey !== null) {
			const resolved = pluginIdByKey.get(entitySchemaPluginKey);
			if (!resolved) {
				return yield* archiveError(
					"invalid_entry",
					`Backup references unmapped plugin key '${entitySchemaPluginKey}'`,
				);
			}
			entitySchemaPluginId = resolved;
		}
		const identity = bootstrapSchemaIdentity(entity.entitySchemaSlug, entitySchemaPluginId);
		const matching = archivedByIdentity.get(identity);
		if (matching) {
			matching.push(entity);
		} else {
			archivedByIdentity.set(identity, [entity]);
		}
	}
	const targetByIdentity = new Map<string, Array<TargetBootstrapEntity>>();
	for (const entity of target) {
		if (!isBootstrapEntity(entity)) {
			continue;
		}
		const identity = bootstrapSchemaIdentity(entity.entitySchemaSlug, entity.entitySchemaPluginId);
		const matching = targetByIdentity.get(identity);
		if (matching) {
			matching.push(entity);
		} else {
			targetByIdentity.set(identity, [entity]);
		}
	}
	const mappings = new Map<string, EntityId>();
	for (const [identity, archivedEntities] of archivedByIdentity) {
		const targetEntities = targetByIdentity.get(identity);
		if (!targetEntities) {
			continue;
		}
		const archivedEntity = archivedEntities[0];
		const targetEntity = targetEntities[0];
		if (archivedEntities.length !== 1 || targetEntities.length !== 1) {
			return yield* archiveError("invalid_entry", "Backup bootstrap entity identity is ambiguous");
		}
		if (!archivedEntity || !targetEntity) {
			return yield* archiveError("invalid_entry", "Backup bootstrap entity mapping is unavailable");
		}
		mappings.set(archivedEntity.id, EntityId.make(targetEntity.id));
	}
	return mappings;
});

export const assertDependencySchemaOwnership = Effect.fn(function* (
	dependency: ArchiveEntityDependency,
	schemaPluginKey: null | string,
) {
	if (
		(dependency.identity.kind === "provider" || dependency.identity.kind === "bootstrap") &&
		schemaPluginKey !== dependency.identity.pluginKey
	) {
		return yield* archiveError(
			"invalid_entry",
			"Backup global dependency schema is not owned by its plugin",
		);
	}
	if (
		dependency.identity.kind === "provider" &&
		(dependency.provider === null ||
			dependency.provider.pluginKey !== dependency.identity.pluginKey ||
			dependency.provider.providerSlug !== dependency.identity.providerSlug)
	) {
		return yield* archiveError(
			"invalid_entry",
			"Backup provider dependency provenance is inconsistent",
		);
	}
	if (
		dependency.identity.kind === "bootstrap" &&
		(dependency.provider !== null ||
			dependency.externalId !== dependency.identity.externalId ||
			dependency.entitySchemaSlug !== dependency.identity.entitySchemaSlug)
	) {
		return yield* archiveError(
			"invalid_entry",
			"Backup bootstrap dependency identity is inconsistent",
		);
	}
	if (dependency.identity.kind === "unmanaged" && dependency.provider !== null) {
		return yield* archiveError(
			"invalid_entry",
			"Backup unmanaged dependency has provider provenance",
		);
	}
	return yield* Effect.void;
});

export const selectTranslationsForRestore = (
	inserted: boolean,
	translations: ArchiveEntitySnapshot["translations"],
) => (inserted ? translations : []);

type ArchiveEntityIdentity = {
	readonly id: string;
	readonly entitySchemaSlug: string;
	readonly entitySchemaPluginKey: null | string;
};

export const preflightProvenance = Effect.fn(function* (
	records: ArchiveRecords,
	archivedEvents: ArchiveSectionReader<ArchiveEvent>,
	pluginIdByKey: ReadonlyMap<string, string>,
	definitions: DefinitionSnapshot,
	requiredPlugins: ReadonlyArray<ArchiveRequiredPlugin>,
	endpointEntities: ReadonlyMap<string, ArchiveEntityIdentity> = new Map(),
) {
	const privateKeys = new Set(records.privatePlugins.map(({ key }) => key));
	const entitiesById = new Map(
		[...records.entities, ...records.entityDependencies].map((entity) => [entity.id, entity]),
	);
	const definition = (kind: string, slug: string, key: null | string) =>
		Effect.map(mappedOwner(pluginIdByKey, key), (owner) => definitionKey(kind, owner, slug));
	const assertOwner = Effect.fn(function* (
		key: null | string,
		schemaDefinition: undefined | { readonly pluginId?: null | string | undefined },
		kind: string,
	) {
		if (!schemaDefinition) {
			return yield* archiveError("invalid_entry", `Backup references an unavailable ${kind}`);
		}
		if ((yield* mappedPluginId(pluginIdByKey, key)) !== (schemaDefinition.pluginId ?? null)) {
			return yield* archiveError(
				"invalid_entry",
				`Backup ${kind} provenance has the wrong plugin owner`,
			);
		}
		return yield* Effect.void;
	});
	const assertArchivedSavedView = Effect.fn(function* (
		reference: ArchiveSavedViewReference,
		kind: string,
	) {
		if (reference.kind === "custom") {
			return yield* Effect.void;
		}
		const key = reference.kind === "plugin" ? reference.pluginKey : null;
		return yield* assertOwner(
			key,
			definitions.savedViews[yield* definition("saved-view", reference.slug, key)],
			kind,
		);
	});
	const contracts = new Map([
		...records.privatePlugins.map((plugin) => [plugin.key, plugin.manifest] as const),
		...requiredPlugins.map(
			(plugin) =>
				[
					pluginPackageKey({ scope: "system", packageId: plugin.packageId }),
					plugin.definitionContract,
				] as const,
		),
	]);
	for (const plugin of records.privatePlugins) {
		for (const imported of plugin.compiledClient?.imports ?? []) {
			const key = pluginPackageKey(imported.reference);
			yield* mappedPluginId(pluginIdByKey, key);
			if (!contracts.get(key)?.client?.exports?.[imported.exportName]) {
				return yield* archiveError(
					"invalid_entry",
					"Backup client dependency references an unavailable export",
				);
			}
		}
	}
	const assertProvider = Effect.fn(function* (
		provider: null | { readonly pluginKey: string; readonly providerSlug: string },
		schemaKey: null | string,
		schemaSlug: string,
	) {
		if (provider) {
			yield* mappedPluginId(pluginIdByKey, provider.pluginKey);
			if (
				provider.pluginKey !== schemaKey ||
				!contracts
					.get(provider.pluginKey)
					?.providers.some(({ slug }) => slug === provider.providerSlug)
			) {
				return yield* archiveError(
					"invalid_entry",
					`Backup provider provenance is not declared by the owner of '${schemaSlug}'`,
				);
			}
		}
		return yield* Effect.void;
	});

	for (const installation of records.installations) {
		yield* mappedPluginId(pluginIdByKey, installation.packageKey);
		const privatePlugin = records.privatePlugins.find(({ key }) => key === installation.packageKey);
		if (privatePlugin) {
			yield* validateRestoredProperties(
				installation.config,
				privatePlugin.manifest.configSchema,
				installation.configuredSecretPaths,
				installation.lifecycleIntent === "needs-configuration" ||
					installation.lifecycleIntent === "incompatible",
			).pipe(Effect.mapError((error) => archiveError("invalid_entry", error.message)));
		}
		yield* resolveRestoredPluginUserSettings(
			installation.userSettings,
			contracts.get(installation.packageKey)?.userSettingsSchema,
		);
		if (installation.homeSavedView) {
			yield* assertArchivedSavedView(installation.homeSavedView, "home saved view");
		}
	}
	for (const integration of records.integrations) {
		if (integration.packageKey !== null) {
			yield* mappedPluginId(pluginIdByKey, integration.packageKey);
		}
		const settingsSchema = resolveIntegrationSettingsSchema(
			integration,
			integration.packageKey === null
				? undefined
				: contracts.get(integration.packageKey)?.integrationProviders,
		);
		if (!settingsSchema) {
			return yield* archiveError(
				"invalid_entry",
				"Backup integration provider is not declared by its owner",
			);
		}
		yield* parsePropertyValues({
			kind: "Integration settings",
			propertiesSchema: settingsSchema,
			properties: integration.providerSpecifics,
			allowedMissingRequiredPaths: integration.configuredSecretPaths.map((path) =>
				path.slice(1).split("/").map(decodePointerSegment),
			),
		}).pipe(Effect.mapError((error) => archiveError("invalid_entry", error.message)));
	}
	for (const entity of records.entities) {
		const schema =
			definitions.entitySchemas[
				yield* definition("entity", entity.entitySchemaSlug, entity.entitySchemaPluginKey)
			];
		yield* assertOwner(entity.entitySchemaPluginKey, schema, "entity schema");
		yield* assertProvider(entity.provider, entity.entitySchemaPluginKey, entity.entitySchemaSlug);
		if (entity.provider !== null && !privateKeys.has(entity.provider.pluginKey)) {
			return yield* archiveError(
				"invalid_entry",
				"Backup user entity cannot use a system provider",
			);
		}
		if (schema) {
			yield* validateProperties(entity.properties, schema.propertiesSchema, "Entity properties");
		}
	}
	for (const dependency of records.entityDependencies) {
		if (
			dependency.entitySchemaPluginKey !== null &&
			privateKeys.has(dependency.entitySchemaPluginKey)
		) {
			return yield* archiveError(
				"invalid_entry",
				"Backup private entity cannot request global scope",
			);
		}
		const schema =
			definitions.entitySchemas[
				yield* definition("entity", dependency.entitySchemaSlug, dependency.entitySchemaPluginKey)
			];
		yield* assertOwner(dependency.entitySchemaPluginKey, schema, "entity schema");
		yield* assertProvider(
			dependency.provider,
			dependency.entitySchemaPluginKey,
			dependency.entitySchemaSlug,
		);
		yield* assertDependencySchemaOwnership(dependency, dependency.entitySchemaPluginKey);
		if (
			dependency.kind === "provider-reference" &&
			!contracts
				.get(dependency.identity.pluginKey)
				?.providers.some(
					(provider) =>
						provider.slug === dependency.identity.providerSlug &&
						provider.rootEntitySchemaSlug === dependency.entitySchemaSlug,
				)
		) {
			return yield* archiveError(
				"invalid_entry",
				"Backup provider reference does not match its declared root schema",
			);
		}
		if (schema && dependency.kind === "snapshot") {
			yield* validateProperties(
				dependency.properties,
				schema.propertiesSchema,
				"Entity properties",
			);
			for (const translation of dependency.translations) {
				if (translation.properties !== null) {
					yield* validateProperties(
						translation.properties,
						schema.propertiesSchema,
						"Translation properties",
					);
				}
			}
		}
		if (dependency.identity.kind !== "unmanaged") {
			yield* mappedPluginId(pluginIdByKey, dependency.identity.pluginKey);
		}
	}
	for (const relationship of records.relationships) {
		if (relationship.scope !== "user") {
			return yield* archiveError(
				"invalid_entry",
				"Backup relationship cannot request global scope",
			);
		}
		const schema =
			definitions.relationshipSchemas[
				yield* definition(
					"relationship",
					relationship.relationshipSchemaSlug,
					relationship.relationshipSchemaPluginKey,
				)
			];
		yield* assertOwner(relationship.relationshipSchemaPluginKey, schema, "relationship schema");
		if (schema) {
			yield* validateProperties(
				relationship.properties,
				schema.propertiesSchema,
				"Relationship properties",
			);
			for (const [id, slug] of [
				[relationship.sourceEntityId, schema.sourceEntitySchemaSlug],
				[relationship.targetEntityId, schema.targetEntitySchemaSlug],
			] as const) {
				const endpoint = entitiesById.get(id) ?? endpointEntities.get(id);
				if (!endpoint) {
					return yield* archiveError(
						"invalid_entry",
						"Backup relationship references an unknown entity",
					);
				}
				if (
					(relationship.relationshipSchemaPluginKey !== null || slug !== null) &&
					endpoint.entitySchemaPluginKey !== relationship.relationshipSchemaPluginKey
				) {
					return yield* archiveError(
						"invalid_entry",
						"Backup relationship endpoint has the wrong schema owner",
					);
				}
				if (slug !== null && endpoint.entitySchemaSlug !== slug) {
					return yield* archiveError(
						"invalid_entry",
						"Backup relationship endpoint has the wrong entity schema",
					);
				}
			}
		}
	}
	for (const override of records.calendarSourceOverrides) {
		yield* assertOwner(
			override.pluginKey,
			definitions.calendarSources[
				yield* definition("calendar-source", override.slug, override.pluginKey)
			],
			"calendar source",
		);
	}
	for (const publication of records.publications) {
		if (
			(publication.definition.mode === "snapshot") !== (publication.snapshot !== null) ||
			(publication.snapshot !== null &&
				(publication.definition.page.kind === "plugin-route") !==
					(publication.snapshot.composition.identity.application === "plugin-route"))
		) {
			return yield* archiveError(
				"invalid_entry",
				"Backup publication snapshot mode is inconsistent",
			);
		}
		yield* importQueryPluginReferences(publication.document, pluginIdByKey);
		yield* Effect.fromResult(
			bindPublicationArguments(publication.document.parameters, publication.definition),
		).pipe(
			Effect.mapError(() =>
				archiveError("invalid_entry", "Backup publication arguments are invalid"),
			),
		);
		if (publication.definition.page.kind === "kernel" && !publication.snapshot) {
			const canonical = kernelPublicationDocument(definitions);
			if (!canonical || !jsonValueEquals(canonical.parameters, publication.document.parameters)) {
				return yield* archiveError(
					"invalid_entry",
					"Backup kernel publication parameters are invalid",
				);
			}
		}
		for (const values of yield* publicationArguments(publication)) {
			if (publication.snapshot) {
				continue;
			}
			for (const { source } of values.sources) {
				if (source.kind === "collection") {
					const entity =
						records.entities.find(({ id }) => id === source.collectionId) ??
						endpointEntities.get(source.collectionId);
					if (entity?.entitySchemaSlug !== "collection" || entity.entitySchemaPluginKey !== null) {
						return yield* archiveError(
							"invalid_entry",
							"Backup publication references an unavailable collection",
						);
					}
				}
				if (source.kind === "saved-view" && source.reference.kind !== "custom") {
					const reference = source.reference;
					yield* assertArchivedSavedView(
						reference.kind === "kernel"
							? reference
							: { kind: "plugin", slug: reference.slug, pluginKey: reference.pluginId },
						"publication argument source",
					);
				}
			}
		}
	}
	for (const view of records.savedViews) {
		if (view.kind === "builtin-override") {
			yield* assertOwner(
				view.pluginKey,
				definitions.savedViews[yield* definition("saved-view", view.slug, view.pluginKey)],
				"saved view",
			);
		} else {
			if (view.pluginKey !== null) {
				yield* mappedPluginId(pluginIdByKey, view.pluginKey);
			}
			let dataSources = yield* importQueryPluginReferences(view.dataSources, pluginIdByKey);
			for (const { source } of (yield* savedArgumentSources(dataSources, view.arguments)).sources) {
				if (source.kind === "saved-view" && source.reference.kind !== "custom") {
					const reference = source.reference;
					yield* assertArchivedSavedView(
						reference.kind === "kernel"
							? reference
							: { kind: "plugin", slug: reference.slug, pluginKey: reference.pluginId },
						"saved argument source",
					);
				}
			}

			const settings = yield* importRendererSettings(view.renderer, view.settings, pluginIdByKey);
			if (isEntityBrowserRenderer(view.renderer)) {
				const decoded = yield* Schema.decodeUnknownEffect(EntityBrowserSavedViewSettings)(
					settings,
				).pipe(Effect.mapError((error) => archiveError("invalid_entry", error.message)));
				const schemas = [
					...decoded.subject.schemas,
					...(decoded.addAction?.type === "provider-search" ? [decoded.addAction.schema] : []),
				];
				if (
					schemas.some(
						({ slug, owner }) => !definitions.entitySchemas[definitionKey("entity", owner, slug)],
					)
				) {
					return yield* archiveError(
						"invalid_entry",
						"Backup renderer references an unavailable entity schema",
					);
				}
			}
			const renderer: SavedViewRenderer =
				view.renderer.kind === "plugin"
					? {
							kind: "plugin",
							exportName: view.renderer.exportName,
							pluginId:
								(yield* mappedPluginId(pluginIdByKey, view.renderer.pluginKey)) ??
								(yield* archiveError("invalid_entry", "Backup renderer owner is unavailable")),
						}
					: view.renderer;
			const page =
				view.renderer.kind === "plugin"
					? contracts.get(view.renderer.pluginKey)?.client?.exports?.[view.renderer.exportName]
					: undefined;
			if (dataSources !== null) {
				dataSources = yield* Effect.fromResult(
					deriveSavedViewQueries(renderer, settings, dataSources, true),
				).pipe(Effect.mapError((error) => archiveError("invalid_entry", error.message)));
			}

			yield* Effect.fromResult(
				validateSavedViewDefinition({
					renderer,
					settings,
					dataSources,
					options: { kernelBuiltin: false },
					pluginPage: page?.kind === "page" ? page : null,
					schemas: Object.values(definitions.entitySchemas).map((entry) =>
						Object.assign({}, entry, {
							packageId: null,
							pluginScope: null,
							isEffective: true,
							browse: entry.browse ?? null,
						}),
					),
				}),
			).pipe(
				Effect.mapError(() =>
					archiveError("invalid_entry", "Backup saved view definition is invalid"),
				),
			);
		}
	}
	for (const subscription of records.notificationSubscriptions) {
		const schema =
			definitions.signalSchemas[
				yield* definition(
					"signal",
					subscription.signalSchemaSlug,
					subscription.signalSchemaPluginKey,
				)
			];
		yield* assertOwner(subscription.signalSchemaPluginKey, schema, "signal schema");
		if (schema && isJsonObject(subscription.metadata)) {
			yield* validateProperties(
				subscription.metadata,
				schema.propertiesSchema,
				"Notification metadata",
			);
		}
	}
	const entitySchemaById = new Map<string, string>();
	for (const { id, entitySchemaSlug, entitySchemaPluginKey } of [
		...entitiesById.values(),
		...endpointEntities.values(),
	]) {
		entitySchemaById.set(id, yield* definition("entity", entitySchemaSlug, entitySchemaPluginKey));
	}
	yield* Stream.runForEach(archivedEvents.read(), (event) =>
		Effect.gen(function* () {
			if (
				(event.sessionEntityId !== null &&
					!entitiesById.has(event.sessionEntityId) &&
					!endpointEntities.has(event.sessionEntityId)) ||
				(!entitiesById.has(event.entityId) && !endpointEntities.has(event.entityId))
			) {
				return yield* archiveError(
					"invalid_entry",
					"Backup event session references an unknown entity",
				);
			}
			const schemaKey = entitySchemaById.get(event.entityId);
			const eventDefinition = schemaKey
				? definitions.entitySchemas[schemaKey]?.eventSchemas[event.eventSchemaSlug]
				: undefined;
			yield* assertOwner(event.eventSchemaPluginKey, eventDefinition, "event schema");
			if (eventDefinition) {
				yield* validateProperties(
					event.properties,
					eventDefinition.propertiesSchema,
					"Event properties",
				);
			}
			return yield* Effect.void;
		}),
	);
	return yield* Effect.void;
});

type DependencyTarget = { readonly id: EntityId; readonly inserted: boolean };

const restoredSavedViewReference = Effect.fn(function* (
	reference: ArchiveSavedViewReference,
	pluginIdByKey: ReadonlyMap<string, string>,
	customViewIds: ReadonlyMap<string, string>,
	kind: string,
) {
	if (reference.kind === "custom") {
		const savedViewId = customViewIds.get(reference.savedViewId);
		return savedViewId
			? ({ kind: reference.kind, savedViewId: SavedViewId.make(savedViewId) } as const)
			: yield* archiveError("invalid_entry", `Backup ${kind} mapping is incomplete`);
	}
	return builtinSavedViewReference(
		yield* mappedPluginId(pluginIdByKey, reference.kind === "plugin" ? reference.pluginKey : null),
		reference.slug,
	);
});

type RestoredEvent = Parameters<EventsRepository["Service"]["insertMany"]>[0][number] & {
	readonly id: string;
	readonly references: ReadonlyArray<EventPropertyReference>;
};

type RestoreRecordBatchContext = {
	readonly eventIdMap: ReadonlyMap<string, string>;
	readonly reminderIds: ReadonlyMap<string, string>;
	readonly entityIdMap: ReadonlyMap<string, EntityId>;
	readonly relationshipIdMap: ReadonlyMap<string, string>;
	readonly customViewIds: ReadonlyMap<string, SavedViewId>;
	readonly bootstrapMappings: ReadonlyMap<string, EntityId>;
	readonly installationIdByKey: ReadonlyMap<string, string>;
	readonly dependencyTargets: ReadonlyMap<string, DependencyTarget>;
	readonly entitySchemaById: ReadonlyMap<EntityId, EntitySchemaSlug>;
};

export class BackupRestoreWriter extends Context.Service<BackupRestoreWriter>()(
	"@ryot-io/kernel-backend/modules/backups/restore/writer/BackupRestoreWriter",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const newUuid = (yield* SecureRandom.SecureRandom).uuidV4();
			const assetReferences = yield* ManagedAssetReferenceLocker.make;
			const auth = yield* AuthRepository;
			const applications = yield* ApplicationsRepository;
			const folds = yield* FoldMarks;
			const eventRepository = yield* EventsRepository;
			const reminders = yield* RemindersRepository;
			const assistant = yield* AssistantRepository;
			const savedViews = yield* SavedViewsRepository;
			const automations = yield* AutomationsRepository;
			const artifacts = yield* ClientArtifactsRepository;
			const integrations = yield* IntegrationsRepository;
			const publications = yield* PublicationsRepository;
			const translations = yield* TranslationsRepository;
			const relationships = yield* RelationshipsRepository;
			const calendarSources = yield* CalendarSourcesRepository;
			const installations = yield* PluginInstallationRepository;
			const assistantProviders = yield* AssistantProviderRepository;
			const staging = yield* BackupStaging;
			const plugins = yield* PluginRepository;
			const entities = yield* EntitiesRepository;
			const groups = yield* EventGroupConstraints.make;
			const admission = yield* AccountAdmission.make;

			const assertRequiredPlugins = Effect.fn("BackupRestoreWriter.assertRequiredPlugins")(
				function* (required: ReadonlyArray<ArchiveRequiredPlugin>) {
					return yield* resolveRequiredPluginIds(
						required,
						yield* plugins.listActiveSystemPlugins(),
					);
				},
			);

			const preflight = Effect.fn("BackupRestoreWriter.preflight")(function* (
				records: ArchiveRecords,
				archivedEvents: ArchiveSectionReader<ArchiveEvent>,
				pluginIdByKey: ReadonlyMap<string, string>,
				definitions: DefinitionSnapshot,
				required: ReadonlyArray<ArchiveRequiredPlugin>,
				endpointEntities: ReadonlyMap<string, ArchiveEntityIdentity> = new Map(),
			) {
				const system = new Map(
					(yield* plugins.listActiveSystemPlugins()).map((plugin) => [
						plugin.manifest.metadata.packageId,
						plugin,
					]),
				);
				const currentContracts: ArchiveRequiredPlugin[] = [];
				const archivedCandidates: Array<Parameters<typeof mergeManifestDefinitions>[1][number]> =
					[];
				const systemIds = new Set<string>();
				for (const plugin of required) {
					const target = system.get(plugin.packageId);
					if (
						!target ||
						pluginIdByKey.get(
							pluginPackageKey({ scope: "system", packageId: plugin.packageId }),
						) !== target.id
					) {
						return yield* unavailable(plugin);
					}
					currentContracts.push({
						...plugin,
						definitionContract: archivePluginDefinitionContract(target.manifest),
					});
					systemIds.add(target.id);
					archivedCandidates.push({ id: target.id, manifest: archivedManifest(target, plugin) });
				}
				const source = definitionSourceFromSnapshot(definitions);
				const archivedDefinitions = yield* Effect.try({
					catch: (error) => archiveError("invalid_entry", unknownToMessage(error)),
					try: () =>
						buildDefinitionSnapshot(
							mergeManifestDefinitions(
								{
									savedViews: source.savedViews.filter(notSystemOwned(systemIds)),
									entitySchemas: source.entitySchemas.filter(notSystemOwned(systemIds)),
									signalSchemas: source.signalSchemas.filter(notSystemOwned(systemIds)),
									calendarSources: source.calendarSources.filter(notSystemOwned(systemIds)),
									relationshipSchemas: source.relationshipSchemas.filter(notSystemOwned(systemIds)),
								},
								archivedCandidates,
							),
						),
				});
				for (const key of collectReferencedPluginKeys(records)) {
					if (!pluginIdByKey.has(key)) {
						return yield* archiveError(
							"invalid_entry",
							`Backup references undeclared plugin key '${key}'`,
						);
					}
				}
				yield* preflightProvenance(
					records,
					archivedEvents,
					pluginIdByKey,
					archivedDefinitions,
					required,
					endpointEntities,
				);
				return yield* preflightProvenance(
					records,
					archivedEvents,
					pluginIdByKey,
					definitions,
					currentContracts,
					endpointEntities,
				);
			});

			const emptyEvents: ArchiveSectionReader<ArchiveEvent> = {
				count: 0,
				sha256: "",
				read: () => Stream.empty,
			};

			const forEachStagePage = Effect.fn("BackupRestoreWriter.forEachStagePage")(function* <E, R>(
				runId: BackupRunId,
				path: StreamedSectionPath,
				visit: (
					rows: Effect.Success<ReturnType<typeof staging.listRecords>>,
				) => Effect.Effect<void, E, R>,
			) {
				let afterId: string | undefined;
				let hasNextPage = true;
				while (hasNextPage) {
					const rows = yield* staging.listRecords(runId, path, afterId);
					hasNextPage = rows.length > 0;
					if (hasNextPage) {
						yield* visit(rows);
						afterId = rows[rows.length - 1]?.id;
					}
				}
			});

			const stageArchive = Effect.fn("BackupRestoreWriter.stageArchive")(function* (
				runId: BackupRunId,
				metadata: ArchiveMetadata,
				sections: ArchiveSections,
				pluginIdByKey: ReadonlyMap<string, string>,
				definitions: DefinitionSnapshot,
			) {
				yield* staging.putRecords(
					runId,
					"installation",
					"installations.ndjson",
					metadata.installations.map((value) => ({ value, id: value.packageKey })),
				);
				const writeSection = (path: StreamedSectionPath, reader: ArchiveSectionReader<unknown>) =>
					Effect.gen(function* () {
						const namespace = archiveSectionNamespace(path);
						let batch: Array<{ readonly id: string; readonly value: unknown }> = [];
						let batchBytes = 0;
						let auxiliaryBatch: Array<{ readonly id: string; readonly value: unknown }> = [];
						let customViewBatch: Array<{ readonly id: string; readonly value: unknown }> = [];
						let dependencyIdentityBatch: Array<{ readonly id: string; readonly value: unknown }> =
							[];
						let auxiliaryNamespace = "entity-translation";
						if (path === "saved-views.ndjson") {
							auxiliaryNamespace = "saved-view-slug";
						}
						if (path === "assistant.ndjson") {
							auxiliaryNamespace = "assistant-identity";
						}

						const flush = Effect.gen(function* () {
							if (batch.length > 0) {
								yield* staging.putRecords(runId, namespace, path, batch);
								batch = [];
								batchBytes = 0;
							}
							if (auxiliaryBatch.length > 0) {
								yield* staging.putRecords(runId, auxiliaryNamespace, "auxiliary", auxiliaryBatch);
								auxiliaryBatch = [];
							}
							if (customViewBatch.length > 0) {
								yield* staging.putRecords(runId, "saved-view-custom", "auxiliary", customViewBatch);
								customViewBatch = [];
							}
							if (dependencyIdentityBatch.length > 0) {
								yield* staging.putRecords(
									runId,
									"dependency-identity",
									"auxiliary",
									dependencyIdentityBatch,
								);
								dependencyIdentityBatch = [];
							}
						});
						yield* Stream.runForEach(reader.read(), (value) =>
							Effect.gen(function* () {
								let id = sectionRecordId(path, value);
								if (path === "assistant.ndjson") {
									const record = yield* Schema.decodeUnknownEffect(ArchiveAssistantRecord)(value);
									id = assistantArchiveId(record.kind, record.id);
									if (record.kind === "message") {
										auxiliaryBatch.push({
											value: { id },
											id: identityTupleKey(
												"message",
												record.conversationId,
												String(record.sequence),
											),
										});
									}
									if (record.kind === "call") {
										auxiliaryBatch.push({
											value: { id },
											id: identityTupleKey(
												"call",
												record.turnId,
												String(record.round),
												String(record.position),
											),
										});
									}
									if (record.kind === "turn") {
										auxiliaryBatch.push({
											value: { id },
											id: identityTupleKey("request", record.conversationId, record.requestId),
										});
									}
								}
								if (id.length === 0) {
									return yield* archiveError(
										"invalid_entry",
										"Backup record identity is invalid",
										path,
									);
								}
								const valueBytes = Buffer.byteLength(yield* encodeUnknownJson(value));
								if (batchBytes + valueBytes > BACKUP_STAGE_PAGE_BYTES) {
									yield* flush;
								}
								batch.push({ id, value });
								batchBytes += valueBytes;
								if (path === "saved-views.ndjson" && isObjectRecord(value)) {
									const kind = value["kind"];
									const slug = value["slug"];
									const owner = value["pluginKey"];
									if (
										(kind === "custom" || kind === "builtin-override") &&
										typeof slug === "string" &&
										(owner === null || typeof owner === "string")
									) {
										auxiliaryBatch.push({
											value: { id, kind, slug, owner },
											id: identityTupleKey(kind, owner, slug),
										});
										if (kind === "custom") {
											customViewBatch.push({ id, value });
										}
									}
								}
								if (
									path === "entity-dependencies.ndjson" &&
									isObjectRecord(value) &&
									value["kind"] === "snapshot" &&
									typeof value["id"] === "string" &&
									Array.isArray(value["translations"])
								) {
									for (const translation of value["translations"]) {
										if (
											isObjectRecord(translation) &&
											typeof translation["language"] === "string"
										) {
											auxiliaryBatch.push({
												id: identityTupleKey(value["id"], translation["language"]),
												value: { entityId: value["id"], language: translation["language"] },
											});
										}
									}
								}
								if (path === "entity-dependencies.ndjson") {
									const dependency =
										yield* Schema.decodeUnknownEffect(ArchiveEntityDependency)(value);
									if (dependency.externalId !== null) {
										dependencyIdentityBatch.push({
											value: { id: dependency.id },
											id: identityTupleKey(
												dependency.entitySchemaPluginKey,
												dependency.entitySchemaSlug,
												dependency.provider?.pluginKey ?? null,
												dependency.provider?.providerSlug ?? null,
												dependency.externalId,
											),
										});
									}
								}
								if (batch.length >= BACKUP_STAGE_BATCH_SIZE) {
									yield* flush;
								}
								return yield* Effect.void;
							}),
						);
						yield* flush;
					});
				for (const path of STREAMED_SECTION_PATHS) {
					yield* writeSection(path, sections[path]);
				}
				yield* collectArchiveReferences(runId, metadata, pluginIdByKey, definitions);
				yield* staging.validateReferences(runId);
				return yield* Effect.void;
			});

			const collectArchiveReferences = Effect.fn("BackupRestoreWriter.collectArchiveReferences")(
				function* (
					runId: BackupRunId,
					metadata: ArchiveMetadata,
					pluginIdByKey: ReadonlyMap<string, string>,
					definitions: DefinitionSnapshot,
				) {
					const contracts = new Map(
						metadata.privatePlugins.map((plugin) => [plugin.key, plugin.manifest] as const),
					);
					const candidates: Array<{
						readonly sourceId: string;
						readonly targetId: string;
						readonly required: boolean;
						readonly sourceNamespace: string;
						readonly targetNamespace: string;
					}> = [];
					const add = (
						sourceNamespace: string,
						sourceId: string,
						targetNamespace: string,
						targetId: null | string,
						required = true,
					) => {
						if (targetId !== null) {
							candidates.push({ sourceId, targetId, required, sourceNamespace, targetNamespace });
						}
					};
					const addProperties = (
						sourceNamespace: string,
						sourceId: string,
						properties: unknown,
						propertiesSchema: PropertySchema<unknown>,
					) => {
						if (!isObjectRecord(properties)) {
							return;
						}
						const refs = collectPropertyReferences(properties, propertiesSchema);
						for (const reference of refs) {
							add(
								sourceNamespace,
								sourceId,
								referenceNamespace(reference.kind),
								reference.id,
								reference.required,
							);
						}
					};
					const flushReferences = Effect.fn(function* () {
						const required = candidates.splice(0).filter((reference) => reference.required);
						for (let offset = 0; offset < required.length; offset += BACKUP_STAGE_BATCH_SIZE) {
							const batch = required.slice(offset, offset + BACKUP_STAGE_BATCH_SIZE);
							yield* staging.addReferences(
								runId,
								batch.map(({ required: _required, ...reference }) => reference),
							);
						}
					});
					const forEachReferencePage = <E, R>(
						path: StreamedSectionPath,
						visit: (
							rows: Effect.Success<ReturnType<typeof staging.listRecords>>,
						) => Effect.Effect<void, E, R>,
					) =>
						forEachStagePage(runId, path, (rows) =>
							Effect.gen(function* () {
								yield* visit(rows);
								yield* flushReferences();
							}),
						);
					yield* forEachReferencePage("assistant.ndjson", (rows) =>
						Effect.gen(function* () {
							for (const row of rows) {
								const value = yield* Schema.decodeUnknownEffect(ArchiveAssistantRecord)(row.value);
								for (const ref of assistantReferences(value)) {
									add("assistant", row.id, ref.namespace, ref.id);
								}
								if (value.kind === "call" && value.call.id !== value.id) {
									return yield* archiveError(
										"invalid_entry",
										"Backup assistant call identity is inconsistent",
									);
								}
								if (value.kind === "call" && value.call.kind === "capability") {
									const [parentRow] = yield* staging.getRecords(runId, "assistant", [
										assistantArchiveId("call", value.call.parentId),
									]);
									const parent = parentRow
										? yield* Schema.decodeUnknownEffect(ArchiveAssistantRecord)(parentRow.value)
										: null;
									if (
										parent?.kind !== "call" ||
										parent.call.kind !== "tool" ||
										parent.turnId !== value.turnId
									) {
										return yield* archiveError(
											"invalid_entry",
											"Backup assistant capability call parent is inconsistent",
										);
									}
								}
								if (value.kind === "output") {
									const [callRow] = yield* staging.getRecords(runId, "assistant", [
										assistantArchiveId("call", value.id),
									]);
									const call = callRow
										? yield* Schema.decodeUnknownEffect(ArchiveAssistantRecord)(callRow.value)
										: null;
									if (call?.kind !== "call" || call.turnId !== value.turnId) {
										return yield* archiveError(
											"invalid_entry",
											"Backup assistant stored output is inconsistent",
										);
									}
								}
								if (value.kind === "message" || value.kind === "call" || value.kind === "output") {
									const [turnRow] = yield* staging.getRecords(runId, "assistant", [
										assistantArchiveId("turn", value.turnId),
									]);
									if (turnRow) {
										const turn = yield* Schema.decodeUnknownEffect(ArchiveAssistantRecord)(
											turnRow.value,
										);
										if (turn.kind !== "turn" || turn.conversationId !== value.conversationId) {
											return yield* archiveError(
												"invalid_entry",
												"Backup assistant turn ownership is inconsistent",
											);
										}
									}
								}
								if (value.kind === "message") {
									const [conversationRow] = yield* staging.getRecords(runId, "assistant", [
										assistantArchiveId("conversation", value.conversationId),
									]);
									if (conversationRow) {
										const conversation = yield* Schema.decodeUnknownEffect(ArchiveAssistantRecord)(
											conversationRow.value,
										);
										if (
											conversation.kind !== "conversation" ||
											conversation.nextSequence <= value.sequence
										) {
											return yield* archiveError(
												"invalid_entry",
												"Backup assistant message sequence is inconsistent",
											);
										}
									}
									for (const part of value.parts) {
										let id: null | string = null;
										if (part.kind === "tool-call") {
											id = part.call.id;
										}
										if (part.kind === "tool-result" || part.kind === "approval") {
											id = part.toolCallId;
										}
										if (id !== null) {
											const [callRow] = yield* staging.getRecords(runId, "assistant", [
												assistantArchiveId("call", id),
											]);
											if (callRow) {
												const call = yield* Schema.decodeUnknownEffect(ArchiveAssistantRecord)(
													callRow.value,
												);
												if (
													call.kind !== "call" ||
													call.conversationId !== value.conversationId ||
													call.turnId !== value.turnId ||
													(part.kind === "tool-call" && !jsonValueEquals(part.call, call.call))
												) {
													return yield* archiveError(
														"invalid_entry",
														"Backup assistant message call is inconsistent",
													);
												}
											}
										}
									}
								}
							}
							return yield* Effect.void;
						}),
					);
					const entitySchemaFor = (slug: string, key: null | string) => {
						const ownerId = key === null ? null : pluginIdByKey.get(key);
						return ownerId === undefined
							? undefined
							: definitions.entitySchemas[definitionKey("entity", definitionOwner(ownerId), slug)];
					};
					const pluginByKey = new Map<string, { readonly manifest: StoredPlugin["manifest"] }>();
					const systemPlugins = yield* plugins.listActiveSystemPlugins();
					for (const [key, pluginId] of pluginIdByKey) {
						const privatePlugin = metadata.privatePlugins.find((plugin) => plugin.key === key);
						const systemPlugin = systemPlugins.find((plugin) => plugin.id === pluginId);
						if (privatePlugin) {
							pluginByKey.set(key, { manifest: privatePlugin.manifest });
						} else if (systemPlugin) {
							pluginByKey.set(key, { manifest: systemPlugin.manifest });
						}
					}
					for (const [key, plugin] of pluginByKey) {
						contracts.set(key, plugin.manifest);
					}
					for (const installation of metadata.installations) {
						const plugin = pluginByKey.get(installation.packageKey)?.manifest;
						if (plugin) {
							addProperties(
								"installation",
								installation.packageKey,
								installation.config,
								plugin.configSchema,
							);
							if (plugin.userSettingsSchema) {
								addProperties(
									"installation",
									installation.packageKey,
									installation.userSettings,
									plugin.userSettingsSchema,
								);
							}
						}
						if (installation.homeSavedView?.kind === "custom") {
							add(
								"installation",
								installation.packageKey,
								"saved-view-custom",
								installation.homeSavedView.savedViewId,
							);
						}
					}
					yield* flushReferences();

					const entityPage = (value: ArchiveUserEntity | ArchiveEntityDependency) => {
						const schema = entitySchemaFor(value.entitySchemaSlug, value.entitySchemaPluginKey);
						if (!schema) {
							return;
						}
						if ("kind" in value) {
							if (value.kind === "snapshot") {
								addProperties("entity", value.id, value.properties, schema.propertiesSchema);
								for (const translation of value.translations) {
									if (translation.properties !== null) {
										addProperties(
											"entity",
											value.id,
											translation.properties,
											schema.propertiesSchema,
										);
									}
								}
							}
							return;
						}
						addProperties("entity", value.id, value.properties, schema.propertiesSchema);
					};
					for (const path of ["entities.ndjson", "entity-dependencies.ndjson"] as const) {
						yield* forEachReferencePage(path, (rows) =>
							Effect.forEach(
								rows,
								(row) =>
									Effect.gen(function* () {
										if (path === "entities.ndjson") {
											const value = yield* Schema.decodeUnknownEffect(ArchiveUserEntity)(row.value);
											entityPage(value);
										} else {
											const value = yield* Schema.decodeUnknownEffect(ArchiveEntityDependency)(
												row.value,
											);
											entityPage(value);
										}
									}),
								{ discard: true },
							),
						);
					}
					yield* forEachReferencePage("relationships.ndjson", (rows) =>
						Effect.forEach(
							rows,
							(row) =>
								Effect.gen(function* () {
									const value = yield* Schema.decodeUnknownEffect(ArchiveRelationship)(row.value);
									add("relationship", value.id, "entity", value.sourceEntityId);
									add("relationship", value.id, "entity", value.targetEntityId);
									const schema =
										definitions.relationshipSchemas[
											definitionKey(
												"relationship",
												definitionOwner(
													value.relationshipSchemaPluginKey === null
														? null
														: (pluginIdByKey.get(value.relationshipSchemaPluginKey) ?? null),
												),
												value.relationshipSchemaSlug,
											)
										];
									if (schema) {
										addProperties(
											"relationship",
											value.id,
											value.properties,
											schema.propertiesSchema,
										);
									}
								}),
							{ discard: true },
						),
					);
					yield* forEachReferencePage("events.ndjson", (rows) =>
						Effect.gen(function* () {
							const values = yield* Effect.forEach(rows, (row) =>
								Schema.decodeUnknownEffect(ArchiveEvent)(row.value),
							);
							const identities = yield* staging.getEntityIdentities(runId, [
								...new Set(values.map((value) => value.entityId)),
							]);
							const identityById = new Map(identities.map((identity) => [identity.id, identity]));
							for (const event of values) {
								add("event", event.id, "entity", event.entityId);
								add("event", event.id, "entity", event.sessionEntityId);
								const identity = identityById.get(event.entityId);
								const schema = identity
									? entitySchemaFor(identity.entitySchemaSlug, identity.entitySchemaPluginKey)
									: undefined;
								const eventSchema = schema?.eventSchemas[event.eventSchemaSlug];
								if (eventSchema) {
									addProperties("event", event.id, event.properties, eventSchema.propertiesSchema);
								}
							}
						}),
					);
					yield* forEachReferencePage("fold-values.ndjson", (rows) =>
						Effect.forEach(
							rows,
							(row) =>
								Schema.decodeUnknownEffect(ArchiveFoldValue)(row.value).pipe(
									Effect.map((value) =>
										add("fold-value", value.entityId, "entity", value.entityId),
									),
								),
							{ discard: true },
						),
					);
					yield* forEachReferencePage("reminders.ndjson", (rows) =>
						Effect.forEach(
							rows,
							(row) =>
								Effect.gen(function* () {
									const value = yield* Schema.decodeUnknownEffect(ArchiveReminder)(row.value);
									add("reminder", value.id, "entity", value.entityId);
									add("reminder", value.id, "entity", value.parentEntityId);
									add("reminder", value.id, "reminder", value.replacementId);
								}),
							{ discard: true },
						),
					);
					yield* forEachReferencePage("publications.ndjson", (rows) =>
						Effect.forEach(
							rows,
							(row) =>
								Effect.gen(function* () {
									const value = yield* Schema.decodeUnknownEffect(ArchivePublication)(row.value);
									for (const values of yield* publicationArguments(value)) {
										if (value.document.parameters && !value.snapshot) {
											addProperties(
												"publication",
												value.id,
												values.bound,
												value.document.parameters,
											);
										}
										for (const { source } of values.sources) {
											if (source.kind === "collection") {
												add(
													"publication",
													value.id,
													"entity",
													source.collectionId,
													!value.snapshot,
												);
											} else if (source.reference.kind === "custom") {
												add(
													"publication",
													value.id,
													"saved-view-custom",
													source.reference.savedViewId,
													!value.snapshot,
												);
											} else if (source.reference.kind === "plugin") {
												add(
													"publication",
													value.id,
													"installation",
													source.reference.pluginId,
													!value.snapshot,
												);
											}
										}
									}
								}),
							{ discard: true },
						),
					);
					yield* forEachReferencePage("saved-views.ndjson", (rows) =>
						Effect.forEach(
							rows,
							(row) =>
								Effect.gen(function* () {
									const value = yield* Schema.decodeUnknownEffect(ArchiveSavedView)(row.value);
									if (value.kind === "custom") {
										const savedValues = yield* savedArgumentSources(
											value.dataSources,
											value.arguments,
										);
										if (value.dataSources?.parameters) {
											addProperties(
												"saved-view",
												value.id,
												savedValues.bound,
												value.dataSources.parameters,
											);
										}
										for (const { source } of savedValues.sources) {
											if (source.kind === "collection") {
												add("saved-view", value.id, "entity", source.collectionId);
											} else if (source.reference.kind === "custom") {
												add(
													"saved-view",
													value.id,
													"saved-view-custom",
													source.reference.savedViewId,
												);
											} else if (source.reference.kind === "plugin") {
												add("saved-view", value.id, "installation", source.reference.pluginId);
											}
										}
										if (value.pluginKey !== null) {
											add("saved-view", value.id, "installation", value.pluginKey);
										}
										if (value.renderer.kind === "plugin") {
											const client = pluginByKey.get(value.renderer.pluginKey)?.manifest.client;
											const page = client?.exports?.[value.renderer.exportName];
											if (page?.kind === "page") {
												addProperties("saved-view", value.id, value.settings, page.settingsSchema);
											}
										}
									}
								}),
							{ discard: true },
						),
					);
					yield* forEachReferencePage("integrations.ndjson", (rows) =>
						Effect.forEach(
							rows,
							(row) =>
								Effect.gen(function* () {
									const value = yield* Schema.decodeUnknownEffect(ArchiveIntegration)(row.value);
									if (value.packageKey !== null) {
										add("integration", value.id, "installation", value.packageKey);
									}
									const settingsSchema = resolveIntegrationSettingsSchema(
										value,
										value.packageKey === null
											? undefined
											: contracts.get(value.packageKey)?.integrationProviders,
									);
									if (settingsSchema) {
										addProperties("integration", value.id, value.providerSpecifics, settingsSchema);
									}
								}),
							{ discard: true },
						),
					);
					yield* forEachReferencePage("notification-subscriptions.ndjson", (rows) =>
						Effect.forEach(
							rows,
							(row) =>
								Effect.gen(function* () {
									const value = yield* Schema.decodeUnknownEffect(ArchiveNotificationSubscription)(
										row.value,
									);
									const schema =
										definitions.signalSchemas[
											definitionKey(
												"signal",
												definitionOwner(
													value.signalSchemaPluginKey === null
														? null
														: (pluginIdByKey.get(value.signalSchemaPluginKey) ?? null),
												),
												value.signalSchemaSlug,
											)
										];
									if (schema && isJsonObject(value.metadata)) {
										addProperties(
											"subscription",
											sectionRecordId("notification-subscriptions.ndjson", value),
											value.metadata,
											schema.propertiesSchema,
										);
									}
								}),
							{ discard: true },
						),
					);

					return yield* Effect.void;
				},
			);

			const preflightArchive = Effect.fn("BackupRestoreWriter.preflightArchive")(function* (
				runId: BackupRunId,
				metadata: ArchiveMetadata,
				pluginIdByKey: ReadonlyMap<string, string>,
				definitions: DefinitionSnapshot,
				required: ReadonlyArray<ArchiveRequiredPlugin>,
				blobs: ReadonlyMap<string, ValidatedArchiveBinary> = new Map(),
			) {
				const pluginManifests = new Map<string, PluginManifest>([
					...(yield* plugins.listActiveSystemPlugins()).map(
						(plugin) => [pluginPackageKey(plugin), plugin.manifest] as const,
					),
					...metadata.privatePlugins.map((plugin) => [plugin.key, plugin.manifest] as const),
				]);

				yield* preflight(
					emptyArchiveRecords(metadata),
					emptyEvents,
					pluginIdByKey,
					definitions,
					required,
				);
				for (const path of STREAMED_SECTION_PATHS) {
					yield* forEachStagePage(runId, path, (rows) =>
						Effect.gen(function* () {
							switch (path) {
								case "events.ndjson": {
									const values = yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchiveEvent)(row.value),
									);
									const ids = [
										...new Set(
											values.flatMap((value) => [
												value.entityId,
												...(value.sessionEntityId === null ? [] : [value.sessionEntityId]),
											]),
										),
									];
									const endpoints = yield* staging.getEntityIdentities(runId, ids);
									const endpointMap = new Map(endpoints.map((endpoint) => [endpoint.id, endpoint]));
									const reader: ArchiveSectionReader<ArchiveEvent> = {
										sha256: "",
										count: values.length,
										read: () => Stream.fromIterable(values),
									};
									yield* preflight(
										emptyArchiveRecords(metadata),
										reader,
										pluginIdByKey,
										definitions,
										required,
										endpointMap,
									);
									break;
								}
								case "entities.ndjson": {
									const values = yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchiveUserEntity)(row.value),
									);
									yield* preflight(
										emptyArchiveRecords(metadata, { entities: values }),
										emptyEvents,
										pluginIdByKey,
										definitions,
										required,
									);
									break;
								}
								case "trackers.ndjson": {
									for (const row of rows) {
										yield* Schema.decodeUnknownEffect(ArchiveTrackerRecord)(row.value);
									}
									break;
								}
								case "assistant.ndjson":
									return yield* Effect.void;
								case "reminders.ndjson": {
									const values = yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchiveReminder)(row.value),
									);
									yield* preflight(
										emptyArchiveRecords(metadata, { reminders: values }),
										emptyEvents,
										pluginIdByKey,
										definitions,
										required,
									);
									break;
								}
								case "saved-views.ndjson": {
									const values = yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchiveSavedView)(row.value),
									);
									yield* preflight(
										emptyArchiveRecords(metadata, { savedViews: values }),
										emptyEvents,
										pluginIdByKey,
										definitions,
										required,
									);
									break;
								}
								case "fold-values.ndjson": {
									yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchiveFoldValue)(row.value),
									);
									break;
								}
								case "publications.ndjson": {
									for (const row of rows) {
										const value = yield* Schema.decodeUnknownEffect(ArchivePublication)(row.value);
										const argumentValues = yield* publicationArguments(value);
										const endpoints = yield* staging.getEntityIdentities(
											runId,
											argumentValues.flatMap(({ sources }) =>
												sources.flatMap(({ source }) =>
													source.kind === "collection" ? [source.collectionId] : [],
												),
											),
										);
										yield* preflight(
											emptyArchiveRecords(metadata, { publications: [value] }),
											emptyEvents,
											pluginIdByKey,
											definitions,
											required,
											new Map(
												endpoints
													.filter(({ section }) => section === "entities.ndjson")
													.map((endpoint) => [endpoint.id, endpoint]),
											),
										);
										const published = value.definition.page;
										if (published.kind === "plugin-route" && !value.snapshot) {
											const key = pluginPackageKey(published);
											const pluginId = pluginIdByKey.get(key);
											const manifest = pluginManifests.get(key);
											const canonical =
												pluginId && manifest
													? publishedPluginDocument(
															PluginId.make(pluginId),
															manifest.queries ?? null,
															value.definition,
														).document
													: null;
											const archived = yield* importQueryPluginReferences(
												value.document,
												pluginIdByKey,
											);
											if (
												!canonical ||
												!jsonValueEquals(canonical.queries, archived?.queries) ||
												Result.isFailure(
													bindPublicationArguments(canonical.parameters, value.definition),
												)
											) {
												return yield* archiveError(
													"invalid_entry",
													"Backup publication document does not match its plugin",
												);
											}
										}
										if (value.snapshot) {
											yield* savedArgumentSources(value.document, value.snapshot.arguments);
											if (
												Buffer.byteLength(
													yield* Schema.encodeEffect(Schema.fromJsonString(RyotQLResponse))(
														value.snapshot.result,
													),
												) > PAGE_BUDGET_BYTES.publication
											) {
												return yield* archiveError(
													"invalid_entry",
													"Backup publication snapshot is too large",
												);
											}
											yield* readPublicationComposition(value.snapshot, blobs);
											yield* checkPublishedComposition(value, pluginManifests);
										}
									}
									break;
								}
								case "integrations.ndjson": {
									const values = yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchiveIntegration)(row.value),
									);
									yield* preflight(
										emptyArchiveRecords(metadata, { integrations: values }),
										emptyEvents,
										pluginIdByKey,
										definitions,
										required,
									);
									break;
								}
								case "relationships.ndjson": {
									const values = yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchiveRelationship)(row.value),
									);
									const ids = [
										...new Set(
											values.flatMap((value) => [value.sourceEntityId, value.targetEntityId]),
										),
									];
									const endpoints = yield* staging.getEntityIdentities(runId, ids);
									const endpointMap = new Map(endpoints.map((endpoint) => [endpoint.id, endpoint]));
									yield* preflight(
										emptyArchiveRecords(metadata, { relationships: values }),
										emptyEvents,
										pluginIdByKey,
										definitions,
										required,
										endpointMap,
									);
									break;
								}
								case "plugin-workspaces.ndjson": {
									for (const row of rows) {
										yield* readArchivedWorkspace(
											yield* Schema.decodeUnknownEffect(ArchivePluginDraft)(row.value),
											metadata,
											blobs,
										);
									}
									break;
								}
								case "entity-dependencies.ndjson": {
									const values = yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchiveEntityDependency)(row.value),
									);
									yield* preflight(
										emptyArchiveRecords(metadata, { entityDependencies: values }),
										emptyEvents,
										pluginIdByKey,
										definitions,
										required,
									);
									break;
								}
								case "calendar-source-overrides.ndjson": {
									const values = yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchiveCalendarSourceOverride)(row.value),
									);
									yield* preflight(
										emptyArchiveRecords(metadata, { calendarSourceOverrides: values }),
										emptyEvents,
										pluginIdByKey,
										definitions,
										required,
									);
									break;
								}
								case "notification-subscriptions.ndjson": {
									const values = yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchiveNotificationSubscription)(row.value),
									);
									yield* preflight(
										emptyArchiveRecords(metadata, { notificationSubscriptions: values }),
										emptyEvents,
										pluginIdByKey,
										definitions,
										required,
									);
									break;
								}
							}
							return yield* Effect.void;
						}),
					);
				}
			});

			const resolveProvider = Effect.fn("BackupRestoreWriter.resolveProvider")(function* (
				pluginIdByKey: ReadonlyMap<string, string>,
				provider: null | { readonly pluginKey: string; readonly providerSlug: string },
			) {
				if (provider === null) {
					return null;
				}
				const pluginId = pluginIdByKey.get(provider.pluginKey);
				const resolved = pluginId
					? yield* plugins.resolveProviderBySlugs({ pluginId, providerSlug: provider.providerSlug })
					: null;
				return (
					resolved ??
					(yield* archiveError("invalid_entry", "Backup requires an unavailable provider"))
				);
			});

			const buildBatchContext = Effect.fn("BackupRestoreWriter.buildBatchContext")(function* (
				runId: BackupRunId,
				metadata: ArchiveMetadata,
				records: ArchiveRecords,
				events: ReadonlyArray<ArchiveEvent>,
				pluginIdByKey: ReadonlyMap<string, string>,
				definitions: DefinitionSnapshot,
				installationIdByKey: ReadonlyMap<string, string>,
			) {
				const entityIds = new Set<string>();
				const relationshipIds = new Set<string>();
				const eventIds = new Set<string>();
				const savedViewIds = new Set<string>();
				const reminderIds = new Set<string>();
				const addPropertyRefs = (
					properties: unknown,
					propertiesSchema: undefined | PropertySchema<unknown>,
				) => {
					if (!propertiesSchema) {
						return;
					}
					for (const reference of collectPropertyReferences(properties, propertiesSchema)) {
						if (reference.kind === "entity-id") {
							entityIds.add(reference.id);
						}
						if (reference.kind === "relationship-id") {
							relationshipIds.add(reference.id);
						}
						if (reference.kind === "event-id") {
							eventIds.add(reference.id);
						}
					}
				};
				const getEntitySchema = (slug: string, key: null | string) => {
					const pluginId = key === null ? null : pluginIdByKey.get(key);
					return pluginId === undefined
						? undefined
						: definitions.entitySchemas[definitionKey("entity", definitionOwner(pluginId), slug)];
				};
				const getRelationshipSchema = (slug: string, key: null | string) => {
					const pluginId = key === null ? null : pluginIdByKey.get(key);
					return pluginId === undefined
						? undefined
						: definitions.relationshipSchemas[
								definitionKey("relationship", definitionOwner(pluginId), slug)
							];
				};
				const contracts = new Map(
					metadata.privatePlugins.map((plugin) => [plugin.key, plugin.manifest] as const),
				);
				const activeSystemPlugins = yield* plugins.listActiveSystemPlugins();
				for (const [key, pluginId] of pluginIdByKey) {
					const system = activeSystemPlugins.find((plugin) => plugin.id === pluginId);
					if (system && !contracts.has(key)) {
						contracts.set(key, system.manifest);
					}
				}
				for (const entity of records.entities) {
					entityIds.add(entity.id);
					addPropertyRefs(
						entity.properties,
						getEntitySchema(entity.entitySchemaSlug, entity.entitySchemaPluginKey)
							?.propertiesSchema,
					);
				}
				for (const dependency of records.entityDependencies) {
					entityIds.add(dependency.id);
					if (dependency.kind === "snapshot") {
						const propertiesSchema = getEntitySchema(
							dependency.entitySchemaSlug,
							dependency.entitySchemaPluginKey,
						)?.propertiesSchema;
						addPropertyRefs(dependency.properties, propertiesSchema);
						for (const translation of dependency.translations) {
							addPropertyRefs(translation.properties, propertiesSchema);
						}
					}
				}
				for (const relationship of records.relationships) {
					relationshipIds.add(relationship.id);
					entityIds.add(relationship.sourceEntityId);
					entityIds.add(relationship.targetEntityId);
					addPropertyRefs(
						relationship.properties,
						getRelationshipSchema(
							relationship.relationshipSchemaSlug,
							relationship.relationshipSchemaPluginKey,
						)?.propertiesSchema,
					);
				}
				for (const reminder of records.reminders) {
					reminderIds.add(reminder.id);
					if (reminder.replacementId !== null) {
						reminderIds.add(reminder.replacementId);
					}
					if (reminder.entityId !== null) {
						entityIds.add(reminder.entityId);
					}
					if (reminder.parentEntityId !== null) {
						entityIds.add(reminder.parentEntityId);
					}
				}
				for (const event of events) {
					entityIds.add(event.entityId);
					if (event.sessionEntityId !== null) {
						entityIds.add(event.sessionEntityId);
					}
				}
				for (const publication of records.publications) {
					for (const values of yield* publicationArguments(publication)) {
						if (publication.document.parameters) {
							addPropertyRefs(values.bound, publication.document.parameters);
						}
						for (const { source } of values.sources) {
							if (source.kind === "collection") {
								entityIds.add(source.collectionId);
							} else if (source.reference.kind === "custom") {
								savedViewIds.add(source.reference.savedViewId);
							}
						}
					}
				}
				const entityIdentityRows = yield* staging.getEntityIdentities(runId, [...entityIds]);
				const entityIdentityById = new Map(
					entityIdentityRows.map((identity) => [identity.id, identity]),
				);
				for (const event of events) {
					const identity = entityIdentityById.get(event.entityId);
					const eventSchema = identity
						? getEntitySchema(identity.entitySchemaSlug, identity.entitySchemaPluginKey)
								?.eventSchemas[event.eventSchemaSlug]
						: undefined;
					addPropertyRefs(event.properties, eventSchema?.propertiesSchema);
				}
				for (const view of records.savedViews) {
					if (view.kind !== "custom") {
						continue;
					}
					savedViewIds.add(view.id);
					if (view.dataSources?.parameters) {
						addPropertyRefs(
							(yield* savedArgumentSources(view.dataSources, view.arguments)).bound,
							view.dataSources.parameters,
						);
					}
					for (const { source } of (yield* savedArgumentSources(view.dataSources, view.arguments))
						.sources) {
						if (source.kind === "collection") {
							entityIds.add(source.collectionId);
						} else if (source.reference.kind === "custom") {
							savedViewIds.add(source.reference.savedViewId);
						}
					}
					if (view.renderer.kind !== "plugin") {
						continue;
					}
					const page = contracts.get(view.renderer.pluginKey)?.client?.exports?.[
						view.renderer.exportName
					];
					if (page?.kind === "page") {
						addPropertyRefs(view.settings, page.settingsSchema);
					}
				}
				for (const integration of records.integrations) {
					const settingsSchema = resolveIntegrationSettingsSchema(
						integration,
						integration.packageKey === null
							? undefined
							: contracts.get(integration.packageKey)?.integrationProviders,
					);
					addPropertyRefs(integration.providerSpecifics, settingsSchema);
				}
				for (const subscription of records.notificationSubscriptions) {
					const pluginId =
						subscription.signalSchemaPluginKey === null
							? null
							: (pluginIdByKey.get(subscription.signalSchemaPluginKey) ?? null);
					const schema =
						definitions.signalSchemas[
							definitionKey("signal", definitionOwner(pluginId), subscription.signalSchemaSlug)
						];
					addPropertyRefs(subscription.metadata, schema?.propertiesSchema);
				}
				for (const installation of metadata.installations) {
					if (installation.homeSavedView?.kind === "custom") {
						savedViewIds.add(installation.homeSavedView.savedViewId);
					}
					const plugin = contracts.get(installation.packageKey);
					if (plugin) {
						addPropertyRefs(installation.config, plugin.configSchema);
						addPropertyRefs(installation.userSettings, plugin.userSettingsSchema);
					}
				}
				const entityIdMap = new Map<string, EntityId>();
				for (const [id, destinationId] of yield* staging.resolveMappings(runId, "entity", [
					...entityIds,
				])) {
					entityIdMap.set(id, EntityId.make(destinationId));
				}
				const relationshipIdMap = yield* staging.resolveMappings(runId, "relationship", [
					...relationshipIds,
				]);
				const eventIdMap = yield* staging.resolveMappings(runId, "event", [...eventIds]);
				const mappedViews = yield* staging.resolveMappings(runId, "saved-view", [...savedViewIds]);
				const customViewIds = new Map(
					[...mappedViews].map(
						([id, destinationId]) => [id, SavedViewId.make(destinationId)] as const,
					),
				);
				const reminderIdsMap = yield* staging.resolveMappings(runId, "reminder", [...reminderIds]);
				const entitySchemaById = new Map<EntityId, EntitySchemaSlug>();
				for (const identity of entityIdentityRows) {
					if (identity.destinationId !== null) {
						entitySchemaById.set(
							EntityId.make(identity.destinationId),
							EntitySchemaSlug.make(identity.entitySchemaSlug),
						);
					}
				}
				for (const entity of records.entities) {
					const destinationId = entityIdMap.get(entity.id);
					if (destinationId) {
						entitySchemaById.set(destinationId, EntitySchemaSlug.make(entity.entitySchemaSlug));
					}
				}
				for (const dependency of records.entityDependencies) {
					const destinationId = entityIdMap.get(dependency.id);
					if (destinationId) {
						entitySchemaById.set(destinationId, EntitySchemaSlug.make(dependency.entitySchemaSlug));
					}
				}
				const currentEntityRows = yield* staging.getEntityIdentities(runId, [
					...records.entities.map(({ id }) => id),
					...records.entityDependencies.map(({ id }) => id),
				]);
				const bootstrapMappings = new Map<string, EntityId>();
				const dependencyTargets = new Map<string, DependencyTarget>();
				for (const row of currentEntityRows) {
					if (row.destinationId === null) {
						continue;
					}
					if (row.section === "entity-dependencies.ndjson") {
						dependencyTargets.set(row.id, {
							inserted: row.inserted,
							id: EntityId.make(row.destinationId),
						});
					}
					if (row.section === "entities.ndjson" && !row.inserted) {
						bootstrapMappings.set(row.id, EntityId.make(row.destinationId));
					}
				}
				return {
					eventIdMap,
					entityIdMap,
					customViewIds,
					entitySchemaById,
					relationshipIdMap,
					bootstrapMappings,
					dependencyTargets,
					installationIdByKey,
					reminderIds: reminderIdsMap,
				} satisfies RestoreRecordBatchContext;
			});

			const restoreAssistantRecord = Effect.fn("BackupRestoreWriter.restoreAssistantRecord")(
				function* (
					userId: UserId,
					record: ArchiveAssistantRecord,
					ids: ReadonlyMap<string, string>,
				) {
					const idFor = (kind: ArchiveAssistantRecord["kind"], id: string) => {
						const mapped = ids.get(assistantArchiveId(kind, id));
						return mapped === undefined
							? archiveError("invalid_entry", "Backup assistant mapping is incomplete")
							: Effect.succeed(mapped);
					};
					const restoredResult = Effect.fn(function* (result: AgentToolResult) {
						return result.truncated === "retained"
							? { ...result, outputId: yield* idFor("call", result.outputId) }
							: result;
					});
					const { kind, ...value } = record;
					const createdAt = parseDate(value.createdAt);
					if (record.kind === "provider") {
						return yield* assistantProviders.insertMany([
							{
								userId,
								createdAt,
								api: record.api,
								model: record.model,
								encryptedApiKey: null,
								baseUrl: record.baseUrl,
								imageInput: record.imageInput,
								contextWindow: record.contextWindow,
								updatedAt: parseDate(record.updatedAt),
								maxOutputTokens: record.maxOutputTokens,
							},
						]);
					}
					const id = yield* idFor(kind, record.id);
					if (record.kind === "conversation") {
						return yield* assistant.insertConversations([
							{
								id,
								userId,
								createdAt,
								title: record.title,
								revision: record.revision,
								nextSequence: record.nextSequence,
								updatedAt: parseDate(record.updatedAt),
							},
						]);
					}
					const conversationId = AssistantConversationId.make(
						yield* idFor("conversation", record.conversationId),
					);
					if (record.kind === "turn") {
						const active =
							record.status === "queued" ||
							record.status === "running" ||
							record.status === "awaiting-approval" ||
							record.status === "awaiting-input";
						return yield* assistant.insertTurns([
							{
								...record,
								id,
								userId,
								createdAt,
								conversationId,
								status: active ? "interrupted" : record.status,
								completedAt: record.completedAt === null ? null : parseDate(record.completedAt),
							},
						]);
					}
					const turnId = AssistantTurnId.make(yield* idFor("turn", record.turnId));
					if (record.kind === "output") {
						return yield* assistant.insertToolOutputs([
							{
								userId,
								turnId,
								createdAt,
								conversationId,
								text: record.text,
								id: yield* idFor("call", record.id),
							},
						]);
					}
					if (record.kind === "call") {
						const call =
							record.call.kind === "capability"
								? {
										...record.call,
										id: AssistantToolCallId.make(id),
										parentId: AssistantToolCallId.make(yield* idFor("call", record.call.parentId)),
									}
								: { ...record.call, id: AssistantToolCallId.make(id) };
						const interrupted = { truncated: false as const, value: { interrupted: true } };
						yield* assistant.insertToolCalls([
							{
								...record,
								id,
								call,
								userId,
								turnId,
								createdAt,
								conversationId,
								decidedAt: record.decidedAt === null ? null : parseDate(record.decidedAt),
								completedAt: record.completedAt === null ? null : parseDate(record.completedAt),
								result: record.result === null ? interrupted : yield* restoredResult(record.result),
							},
						]);
						if (record.result === null && record.call.kind !== "capability") {
							const sequence = yield* assistant.reserveSequence(conversationId);
							if (sequence === null) {
								return yield* archiveError(
									"invalid_entry",
									"Restored assistant conversation is missing",
								);
							}
							yield* assistant.insertMessages([
								{
									userId,
									turnId,
									sequence,
									createdAt,
									role: "tool",
									conversationId,
									id: yield* newUuid,
									round: record.round,
									parts: [
										{
											kind: "tool-result",
											result: interrupted,
											toolCallId: AssistantToolCallId.make(id),
										},
									],
								},
							]);
						}
						return yield* Effect.void;
					}
					const kept = record.parts.filter(
						(part) =>
							part.kind !== "plugin-preview" &&
							part.kind !== "preview-capture" &&
							part.kind !== "tool-call-slot",
					);
					const parts = yield* Effect.forEach(kept, (part) =>
						Effect.gen(function* () {
							if (part.kind === "tool-call") {
								return {
									...part,
									call: {
										...part.call,
										id: AssistantToolCallId.make(yield* idFor("call", part.call.id)),
									},
								};
							}
							if (part.kind === "tool-result") {
								return {
									...part,
									result: yield* restoredResult(part.result),
									toolCallId: AssistantToolCallId.make(yield* idFor("call", part.toolCallId)),
								};
							}
							if (part.kind === "approval") {
								return {
									...part,
									toolCallId: AssistantToolCallId.make(yield* idFor("call", part.toolCallId)),
								};
							}
							// Restored history drops captures, so reasoning can't be replayed as it was made.
							if (part.kind === "reasoning") {
								return { ...part, replay: null };
							}
							return part;
						}),
					);
					return yield* assistant.insertMessages([
						{
							parts,
							userId,
							turnId,
							createdAt,
							conversationId,
							role: record.role,
							round: record.round,
							sequence: record.sequence,
							id: AssistantMessageId.make(id),
						},
					]);
				},
			);

			const restoreEventBatch = Effect.fn("BackupRestoreWriter.restoreEventBatch")(function* (
				batch: ReadonlyArray<RestoredEvent>,
			) {
				if ((yield* eventRepository.insertMany(batch)).length !== batch.length) {
					return yield* archiveError(
						"duplicate_record_id",
						"Backup contains a duplicate event id",
						"events.ndjson",
					);
				}
				return yield* eventRepository.insertReferences(
					batch.flatMap((event) =>
						event.references.map((reference) => ({ ...reference, referencingEventId: event.id })),
					),
				);
			});

			const restoreRecordBatch = Effect.fn("BackupRestoreWriter.restoreRecordBatch")(function* (
				userId: UserId,
				records: ArchiveRecords,
				events: ReadonlyArray<ArchiveEvent>,
				assetLocators: ReadonlyMap<string, AssetLocator>,
				pluginIdByKey: ReadonlyMap<string, string>,
				definitions: DefinitionSnapshot,
				context: RestoreRecordBatchContext,
				blobs: ReadonlyMap<string, ValidatedArchiveBinary>,
			) {
				const privatePlugins = yield* plugins.listPrivateForUser(userId);
				const systemPlugins = yield* plugins.listActiveSystemPlugins();
				const installedPlugins = new Map(
					[
						...systemPlugins.map((plugin) => ({
							id: plugin.id,
							client: plugin.manifest.client,
							queries: plugin.manifest.queries,
							configSchema: plugin.manifest.configSchema,
							userSettingsSchema: plugin.manifest.userSettingsSchema,
							integrationProviders: plugin.manifest.integrationProviders,
						})),
						...privatePlugins.map((plugin) => ({
							id: plugin.id,
							client: plugin.manifest.client,
							queries: plugin.manifest.queries,
							configSchema: plugin.manifest.configSchema,
							userSettingsSchema: plugin.manifest.userSettingsSchema,
							integrationProviders: plugin.manifest.integrationProviders,
						})),
					].map((plugin) => [plugin.id, plugin]),
				);
				const getEntitySchema = (slug: string, key: null | string) => {
					const owner = key === null ? null : pluginIdByKey.get(key);
					return owner === undefined
						? undefined
						: definitions.entitySchemas[definitionKey("entity", definitionOwner(owner), slug)];
				};
				const getRelationshipSchema = (slug: string, key: null | string) => {
					const owner = key === null ? null : pluginIdByKey.get(key);
					return owner === undefined
						? undefined
						: definitions.relationshipSchemas[
								definitionKey("relationship", definitionOwner(owner), slug)
							];
				};
				const rewriteProperties = (
					properties: Record<string, unknown>,
					propertiesSchema: PropertySchema<unknown>,
				) =>
					Effect.gen(function* () {
						const references = yield* rewritePropertyReferences(
							yield* decodeArchiveJsonObject(properties).pipe(Effect.orDie),
							propertiesSchema,
							context.entityIdMap,
							context.relationshipIdMap,
							(id) => context.eventIdMap.get(id),
						);
						return yield* rewriteManagedAssetLocators(references, propertiesSchema, assetLocators);
					}).pipe(Effect.mapError(archiveReferenceError));

				const entityRows: Array<InsertEntityInput & { readonly id: EntityId }> = [];
				for (const entity of records.entities) {
					const id = context.entityIdMap.get(entity.id);
					if (!id) {
						return yield* archiveError("invalid_entry", "Backup entity mapping is incomplete");
					}
					if (context.bootstrapMappings.has(entity.id)) {
						continue;
					}
					const schema = getEntitySchema(entity.entitySchemaSlug, entity.entitySchemaPluginKey);
					if (!schema) {
						return yield* archiveError(
							"invalid_entry",
							"Backup references an unavailable entity schema",
						);
					}
					const provider = yield* resolveProvider(pluginIdByKey, entity.provider);
					const properties = yield* rewriteProperties(entity.properties, schema.propertiesSchema);
					yield* validateProperties(properties, schema.propertiesSchema, "Entity properties");
					entityRows.push({
						id,
						userId,
						properties,
						scope: "user",
						name: entity.name,
						providerId: provider?.id,
						createdAt: parseDate(entity.createdAt),
						updatedAt: parseDate(entity.updatedAt),
						externalId: entity.externalId ?? undefined,
						entitySchemaSlug: EntitySchemaSlug.make(entity.entitySchemaSlug),
						populatedAt: entity.populatedAt ? parseDate(entity.populatedAt) : null,
						entitySchemaPluginId:
							entity.entitySchemaPluginKey === null
								? null
								: (pluginIdByKey.get(entity.entitySchemaPluginKey) ?? null),
					});
				}
				if ((yield* entities.insertMany(entityRows)).length !== entityRows.length) {
					return yield* archiveError(
						"invalid_entry",
						"Backup entity mapping changed during restore",
					);
				}

				const translationRows: Array<typeof entityTranslation.$inferInsert> = [];
				for (const dependency of records.entityDependencies) {
					const schema = getEntitySchema(
						dependency.entitySchemaSlug,
						dependency.entitySchemaPluginKey,
					);
					const target = context.dependencyTargets.get(dependency.id);
					if (!schema || !target) {
						return yield* archiveError("invalid_entry", "Backup dependency mapping is incomplete");
					}
					if (target.inserted && dependency.kind === "snapshot") {
						const properties = yield* rewriteProperties(
							dependency.properties,
							schema.propertiesSchema,
						);
						yield* validateProperties(properties, schema.propertiesSchema, "Entity properties");
						yield* assetReferences
							.lock([{ properties, ownerUserId: null, propertiesSchema: schema.propertiesSchema }])
							.pipe(Effect.catchTag("ManagedAssetReferenceRejected", assetForbidden));
						const provider = yield* resolveProvider(pluginIdByKey, dependency.provider);
						const { contentGeneration } = yield* entities.replaceGlobalEntity({
							properties,
							id: target.id,
							name: dependency.name,
							providerId: provider?.id ?? null,
							externalId: dependency.externalId,
							createdAt: parseDate(dependency.createdAt),
							updatedAt: parseDate(dependency.updatedAt),
							entitySchemaSlug: dependency.entitySchemaSlug,
							populatedAt: dependency.populatedAt ? parseDate(dependency.populatedAt) : null,
							entitySchemaPluginId:
								dependency.entitySchemaPluginKey === null
									? null
									: (pluginIdByKey.get(dependency.entitySchemaPluginKey) ?? null),
						});
						for (const translation of selectTranslationsForRestore(true, dependency.translations)) {
							const translationProperties =
								translation.properties === null
									? null
									: yield* rewriteProperties(translation.properties, schema.propertiesSchema);
							if (translationProperties !== null) {
								yield* assetReferences
									.lock([
										{
											ownerUserId: null,
											properties: translationProperties,
											propertiesSchema: schema.propertiesSchema,
										},
									])
									.pipe(Effect.catchTag("ManagedAssetReferenceRejected", assetForbidden));
							}
							translationRows.push({
								entityId: target.id,
								name: translation.name,
								language: translation.language,
								properties: translationProperties,
								sourceContentGeneration: contentGeneration,
								createdAt: parseDate(translation.createdAt),
								updatedAt: parseDate(translation.updatedAt),
								populatedAt: translation.populatedAt ? parseDate(translation.populatedAt) : null,
							});
						}
					}
				}
				yield* translations.insertMany(translationRows);

				const relationshipRows: Array<Parameters<typeof relationships.insertMany>[0][number]> = [];
				for (const relationship of records.relationships) {
					const schema = getRelationshipSchema(
						relationship.relationshipSchemaSlug,
						relationship.relationshipSchemaPluginKey,
					);
					if (
						!schema ||
						relationship.scope !== "user" ||
						(relationship.key !== undefined) !== (schema.keyed === true)
					) {
						return yield* archiveError("invalid_entry", "Backup relationship mapping is invalid");
					}
					const rewritten = yield* rewriteRelationshipReferences(relationship, context.entityIdMap);
					const properties = yield* rewriteProperties(
						relationship.properties,
						schema.propertiesSchema,
					);
					yield* validateProperties(properties, schema.propertiesSchema, "Relationship properties");
					relationshipRows.push({
						userId,
						properties,
						scope: "user",
						...(relationship.key === undefined ? {} : { key: relationship.key }),
						createdAt: parseDate(relationship.createdAt),
						sourceEntityId: EntityId.make(rewritten.sourceEntityId),
						targetEntityId: EntityId.make(rewritten.targetEntityId),
						relationshipSchemaSlug: RelationshipSchemaSlug.make(
							relationship.relationshipSchemaSlug,
						),
						relationshipSchemaPluginId:
							relationship.relationshipSchemaPluginKey === null
								? null
								: (pluginIdByKey.get(relationship.relationshipSchemaPluginKey) ?? null),
						id: RelationshipId.make(
							context.relationshipIdMap.get(relationship.id) ??
								(yield* archiveError("invalid_entry", "Backup relationship mapping is incomplete")),
						),
					});
				}
				if (
					(yield* relationships.insertMany(relationshipRows)).length !== relationshipRows.length
				) {
					return yield* archiveError(
						"invalid_entry",
						"Backup relationship mapping changed during restore",
					);
				}

				if (records.reminders.length > 0) {
					yield* admission.currentAccount(userId);
					const reminderRows: Array<typeof reminder.$inferInsert> = [];
					for (const row of records.reminders) {
						const unfinished = row.state === "scheduled" || row.state === "processing";
						const entityId = row.entityId === null ? null : context.entityIdMap.get(row.entityId);
						const parentEntityId =
							row.parentEntityId === null ? null : context.entityIdMap.get(row.parentEntityId);
						if (entityId === undefined || parentEntityId === undefined) {
							return yield* archiveError(
								"invalid_entry",
								"Backup reminder entity mapping is incomplete",
							);
						}
						reminderRows.push({
							userId,
							entityId,
							parentEntityId,
							reason: row.reason,
							message: row.message,
							outcome: row.outcome,
							entityTitle: row.entityTitle,
							createdAt: parseDate(row.createdAt),
							updatedAt: parseDate(row.updatedAt),
							timezone: unfinished ? null : row.timezone,
							state: unfinished ? "needs-scheduling" : row.state,
							settledAt: row.settledAt === null ? null : parseDate(row.settledAt),
							dueAt: unfinished || row.dueAt === null ? null : parseDate(row.dueAt),
							processingAt: row.processingAt === null ? null : parseDate(row.processingAt),
							replacementId:
								row.replacementId === null ? null : context.reminderIds.get(row.replacementId),
							id:
								context.reminderIds.get(row.id) ??
								(yield* archiveError("invalid_entry", "Backup reminder mapping is incomplete")),
							originalSchedule: unfinished
								? {
										dueAt: row.dueAt,
										timezone: row.timezone,
										date: row.originalSchedule?.date ?? null,
										mayHaveSent:
											row.state === "processing" || row.originalSchedule?.mayHaveSent === true,
									}
								: row.originalSchedule,
						});
					}
					yield* reminders.insertMany(reminderRows);
				}

				const eventBatch: Parameters<typeof restoreEventBatch>[0][number][] = [];
				for (const event of events) {
					const entityId = context.entityIdMap.get(event.entityId);
					if (!entityId) {
						return yield* archiveError(
							"invalid_entry",
							"Backup event references an unknown entity",
						);
					}
					const entitySchemaSlug = context.entitySchemaById.get(entityId);
					if (!entitySchemaSlug) {
						return yield* archiveError(
							"invalid_entry",
							"Backup event references an unknown entity schema",
						);
					}
					const propertiesSchema = getEntitySchema(entitySchemaSlug, event.eventSchemaPluginKey)
						?.eventSchemas[event.eventSchemaSlug]?.propertiesSchema;
					if (!propertiesSchema) {
						return yield* archiveError(
							"invalid_entry",
							"Backup references an unavailable event schema",
						);
					}
					const rewritten = yield* rewriteEventReferences(
						event,
						propertiesSchema,
						context.entityIdMap,
						context.relationshipIdMap,
						(id) => context.eventIdMap.get(id),
					);
					const properties = yield* rewriteManagedAssetLocators(
						rewritten.properties,
						propertiesSchema,
						assetLocators,
					).pipe(Effect.mapError(archiveReferenceError));
					yield* validateProperties(properties, propertiesSchema, "Event properties");
					eventBatch.push({
						userId,
						entityId,
						properties,
						orderKey: event.orderKey,
						createdAt: parseDate(event.createdAt),
						updatedAt: parseDate(event.updatedAt),
						eventSchemaSlug: event.eventSchemaSlug,
						occurredAt: parseDate(event.occurredAt),
						orderCreatedAt: parseDate(event.orderCreatedAt),
						references: eventPropertyReferences(propertiesSchema, properties),
						id: sha256Hex(identityTupleKey("backup-event", userId, event.id)),
						sessionEntityId: rewritten.sessionEntityId
							? EntityId.make(rewritten.sessionEntityId)
							: null,
						eventSchemaPluginId:
							event.eventSchemaPluginKey === null
								? null
								: (pluginIdByKey.get(event.eventSchemaPluginKey) ?? null),
					});
					if (eventBatch.length >= RESTORE_EVENT_BATCH_SIZE) {
						yield* restoreEventBatch(eventBatch.splice(0));
					}
				}
				yield* restoreEventBatch(eventBatch.splice(0));

				for (const view of records.savedViews) {
					if (view.kind === "builtin-override") {
						const pluginId = yield* mappedPluginId(pluginIdByKey, view.pluginKey);
						if (
							!definitions.savedViews[
								definitionKey("saved-view", definitionOwner(pluginId), view.slug)
							]
						) {
							return yield* archiveError(
								"invalid_entry",
								"Backup references an unavailable built-in saved view",
							);
						}
						yield* savedViews.upsertOverride({
							userId,
							pluginId,
							slug: view.slug,
							isHidden: view.isHidden,
							sortOrder: view.sortOrder,
						});
						continue;
					}
					const pluginInstallationId =
						view.pluginKey === null ? null : context.installationIdByKey.get(view.pluginKey);
					if (view.pluginKey !== null && !pluginInstallationId) {
						return yield* archiveError(
							"invalid_entry",
							"Backup saved view installation mapping is invalid",
						);
					}
					let renderer: SavedViewRenderer;
					if (view.renderer.kind === "plugin") {
						const pluginId = pluginIdByKey.get(view.renderer.pluginKey);
						if (!pluginId) {
							return yield* archiveError(
								"invalid_entry",
								"Backup saved view renderer mapping is invalid",
							);
						}
						renderer = { pluginId, kind: "plugin", exportName: view.renderer.exportName };
					} else {
						renderer = view.renderer;
					}
					const pluginPage =
						renderer.kind === "plugin"
							? installedPlugins.get(renderer.pluginId)?.client?.exports?.[renderer.exportName]
							: undefined;
					let dataSources = yield* importQueryPluginReferences(view.dataSources, pluginIdByKey);
					const sourceArguments = yield* importSavedArguments(
						dataSources,
						view.arguments,
						pluginIdByKey,
						context.entityIdMap,
						context.customViewIds,
					);
					const argumentsValue = dataSources?.parameters
						? yield* rewriteProperties(sourceArguments, dataSources.parameters)
						: sourceArguments;
					let settings = yield* importRendererSettings(view.renderer, view.settings, pluginIdByKey);
					if (pluginPage?.kind === "page") {
						settings = yield* rewriteProperties(settings, pluginPage.settingsSchema);
					}
					if (dataSources !== null) {
						dataSources = yield* Effect.fromResult(
							deriveSavedViewQueries(renderer, settings, dataSources, true),
						).pipe(Effect.mapError((error) => archiveError("invalid_entry", error.message)));
					}

					yield* Effect.fromResult(
						validateSavedViewDefinition({
							renderer,
							settings,
							dataSources,
							options: { kernelBuiltin: false },
							pluginPage: pluginPage?.kind === "page" ? pluginPage : null,
							schemas: Object.values(definitions.entitySchemas).map((entry) =>
								Object.assign({}, entry, {
									packageId: null,
									pluginScope: null,
									isEffective: true,
									browse: entry.browse ?? null,
								}),
							),
						}),
					).pipe(
						Effect.mapError(() =>
							archiveError("invalid_entry", "Backup saved view definition is invalid"),
						),
					);
					if (pluginPage?.kind === "page") {
						yield* assetReferences
							.lock([
								{
									ownerUserId: userId,
									properties: settings,
									propertiesSchema: pluginPage.settingsSchema,
								},
							])
							.pipe(Effect.catchTag("ManagedAssetReferenceRejected", assetForbidden));
					}
					const [restored] = yield* savedViews.insertMany([
						{
							userId,
							renderer,
							settings,
							dataSources,
							slug: view.slug,
							icon: view.icon,
							pluginInstallationId,
							sort: view.sort ?? null,
							isHidden: view.isHidden,
							arguments: argumentsValue,
							sortOrder: view.sortOrder,
							filter: view.filter ?? null,
							createdAt: parseDate(view.createdAt),
							updatedAt: parseDate(view.updatedAt),
							name: yield* restoredDisplayText(pluginIdByKey, view.name),
							id:
								context.customViewIds.get(view.id) ??
								(yield* archiveError("invalid_entry", "Backup custom view mapping is incomplete")),
						},
					]);
					if (!restored) {
						return yield* archiveError("invalid_entry", "Backup saved view could not be restored");
					}
				}
				for (const override of records.calendarSourceOverrides) {
					const pluginId = yield* mappedPluginId(pluginIdByKey, override.pluginKey);
					if (
						pluginId === null ||
						!definitions.calendarSources[
							definitionKey("calendar-source", definitionOwner(pluginId), override.slug)
						]
					) {
						return yield* archiveError(
							"invalid_entry",
							"Backup references an unavailable calendar source",
						);
					}
					yield* calendarSources.upsertOverride(
						{ userId, pluginId, slug: override.slug },
						override.isHidden,
					);
				}
				for (const publication of records.publications) {
					const routePluginId =
						publication.definition.page.kind === "plugin-route" && !publication.snapshot
							? pluginIdByKey.get(pluginPackageKey(publication.definition.page))
							: undefined;
					const document = routePluginId
						? publishedPluginDocument(
								PluginId.make(routePluginId),
								installedPlugins.get(routePluginId)?.queries ?? null,
								publication.definition,
							).document
						: yield* importQueryPluginReferences(publication.document, pluginIdByKey);
					if (!document) {
						return yield* archiveError("invalid_entry", "Backup publication document is missing");
					}
					const frozen = publication.snapshot !== null;
					const rewriteArguments = Effect.fnUntraced(function* (
						values: Readonly<Record<string, JsonValue>>,
					) {
						const sources = yield* importSavedArguments(
							document,
							values,
							pluginIdByKey,
							context.entityIdMap,
							context.customViewIds,
							{ frozen, partial: true },
						);
						const entityIds = new Map(context.entityIdMap);
						const relationshipIds = new Map(context.relationshipIdMap);
						if (frozen && document.parameters) {
							for (const reference of collectPropertyReferences(sources, document.parameters)) {
								if (reference.kind === "entity-id" && !entityIds.has(reference.id)) {
									entityIds.set(reference.id, EntityId.make(reference.id));
								}
								if (reference.kind === "relationship-id" && !relationshipIds.has(reference.id)) {
									relationshipIds.set(reference.id, reference.id);
								}
							}
						}
						const references = document.parameters
							? yield* rewritePropertyReferences(
									sources,
									document.parameters,
									entityIds,
									relationshipIds,
									(id) => context.eventIdMap.get(id) ?? (frozen ? id : undefined),
								).pipe(Effect.mapError((error) => archiveError(error.code, error.message)))
							: sources;
						return yield* Schema.decodeUnknownEffect(Schema.Record(Schema.String, JsonValue))(
							yield* rewritePublicationAssets(references, assetLocators),
						);
					});
					const definition = {
						...publication.definition,
						arguments: yield* rewriteArguments(publication.definition.arguments),
					};
					let snapshot = null;
					let capturedArtifacts: readonly ClientArtifact[] = [];
					if (publication.snapshot) {
						const captured = publication.snapshot;
						capturedArtifacts = yield* readPublicationComposition(captured, blobs);
						snapshot = {
							document,
							arguments: yield* rewriteArguments(captured.arguments),
							composition: importPublicationComposition(captured.composition, pluginIdByKey),
							result: yield* Schema.decodeUnknownEffect(RyotQLResponse)(
								yield* rewritePublicationAssets(captured.result, assetLocators),
							),
							settings: yield* Schema.decodeUnknownEffect(Schema.Record(Schema.String, JsonValue))(
								yield* rewritePublicationAssets(captured.settings, assetLocators),
							),
						};
					}
					for (const captured of capturedArtifacts) {
						yield* artifacts.persistClientArtifact(captured);
					}
					yield* publications.insertMany([
						{
							userId,
							snapshot,
							definition,
							icon: publication.icon,
							title: publication.title,
							description: publication.description,
							showOwnerName: publication.showOwnerName,
							createdAt: parseDate(publication.createdAt),
						},
					]);
				}
				for (const integration of records.integrations) {
					const pluginId =
						integration.packageKey === null ? undefined : pluginIdByKey.get(integration.packageKey);
					const plugin = pluginId ? installedPlugins.get(pluginId) : undefined;
					const settingsSchema = resolveIntegrationSettingsSchema(
						integration,
						plugin?.integrationProviders,
					);
					const pluginInstallationId =
						integration.packageKey === null
							? null
							: context.installationIdByKey.get(integration.packageKey);
					if (
						!settingsSchema ||
						pluginInstallationId === undefined ||
						(integration.packageKey !== null && !plugin)
					) {
						return yield* archiveError("invalid_entry", "Backup integration mapping is invalid");
					}
					const providerSpecifics = yield* rewriteProperties(
						integration.providerSpecifics,
						settingsSchema,
					);
					yield* validateIntegrationSettings(integration, providerSpecifics, settingsSchema);
					if (
						isIntegrationSettingsTooLarge({
							providerSpecifics,
							name: integration.name,
							provider: integration.provider,
						})
					) {
						return yield* archiveError(
							"invalid_entry",
							`Backup integration settings exceed ${INTEGRATION_LIMITS.settingsBytes} UTF-8 bytes`,
						);
					}
					yield* integrations.insertMany([
						{
							userId,
							providerSpecifics,
							id: yield* newUuid,
							lot: integration.lot,
							pluginInstallationId,
							name: integration.name,
							provider: integration.provider,
							sourceKey: integration.sourceKey,
							extraSettings: integration.extraSettings,
							createdAt: parseDate(integration.createdAt),
							updatedAt: parseDate(integration.updatedAt),
							minimumProgress: integration.minimumProgress,
							maximumProgress: integration.maximumProgress,
							isDisabled: resolveRestoredIntegrationDisabled(integration, settingsSchema),
							lastFinishedAt: integration.lastFinishedAt
								? parseDate(integration.lastFinishedAt)
								: null,
							webhookToken:
								pluginInstallationId === null || integration.lot === "sink"
									? IntegrationWebhookToken.make(yield* newUuid)
									: null,
						},
					]);
				}
				for (const subscription of records.notificationSubscriptions) {
					const pluginId =
						subscription.signalSchemaPluginKey === null
							? null
							: pluginIdByKey.get(subscription.signalSchemaPluginKey);
					if (pluginId === undefined) {
						return yield* archiveError("invalid_entry", "Backup subscription mapping is invalid");
					}
					const definition =
						definitions.signalSchemas[
							definitionKey("signal", definitionOwner(pluginId), subscription.signalSchemaSlug)
						];
					if (!definition) {
						return yield* archiveError(
							"invalid_entry",
							"Backup references an unavailable notification subscription",
						);
					}
					const metadataValue =
						subscription.metadata && isJsonObject(subscription.metadata)
							? yield* rewriteProperties(subscription.metadata, definition.propertiesSchema)
							: subscription.metadata;
					const restored = yield* automations.replaceNotificationSubscription({
						userId,
						metadata: metadataValue,
						signalSchemaPluginId: pluginId,
						isActive: subscription.isActive,
						signalSchemaSlug: SignalSchemaSlug.make(subscription.signalSchemaSlug),
					});
					if (!restored) {
						return yield* archiveError(
							"invalid_entry",
							"Backup target is missing a notification subscription",
						);
					}
				}
				return yield* Effect.void;
			});

			const allocateArchiveMappings = Effect.fn("BackupRestoreWriter.allocateArchiveMappings")(
				function* (userId: UserId, runId: BackupRunId, pluginIdByKey: ReadonlyMap<string, string>) {
					yield* staging.assertBootstrapArchiveUnambiguous(userId, runId, pluginIdByKey);
					const systemIds = new Set(
						(yield* plugins.listActiveSystemPlugins()).map((plugin) => plugin.id),
					);
					for (const path of STREAMED_SECTION_PATHS) {
						yield* forEachStagePage(runId, path, (rows) =>
							Effect.gen(function* () {
								const mappings: Array<{
									readonly id: string;
									readonly inserted?: boolean;
									readonly destinationId: string;
								}> = [];
								switch (path) {
									case "events.ndjson": {
										const values = yield* Effect.forEach(rows, (row) =>
											Schema.decodeUnknownEffect(ArchiveEvent)(row.value),
										);
										for (const value of values) {
											mappings.push({
												id: value.id,
												destinationId: sha256Hex(
													identityTupleKey("backup-event", userId, value.id),
												),
											});
										}
										break;
									}
									case "entities.ndjson": {
										const values = yield* Effect.forEach(rows, (row) =>
											Schema.decodeUnknownEffect(ArchiveUserEntity)(row.value),
										);
										const bootstrap = values.filter((value) => isBootstrapEntity(value));
										const scopes = new Map<
											string,
											{ entitySchemaSlug: EntitySchemaSlug; entitySchemaPluginId: null | string }
										>();
										for (const entity of bootstrap) {
											const pluginId =
												entity.entitySchemaPluginKey === null
													? null
													: pluginIdByKey.get(entity.entitySchemaPluginKey);
											if (pluginId === undefined) {
												return yield* archiveError(
													"invalid_entry",
													"Backup bootstrap schema owner is unavailable",
												);
											}
											const scope = {
												entitySchemaPluginId: pluginId,
												entitySchemaSlug: EntitySchemaSlug.make(entity.entitySchemaSlug),
											};
											scopes.set(bootstrapSchemaIdentity(entity.entitySchemaSlug, pluginId), scope);
										}
										const existing = yield* entities.findUserEntitiesWithoutProvenance({
											userId,
											scopes: [...scopes.values()],
										});
										const bootstrapMappings = yield* resolveBootstrapEntityMappings(
											values,
											[...existing.values()].map(
												({ id, externalId, entitySchemaSlug, entitySchemaPluginId }) => ({
													id,
													externalId,
													provider: null,
													entitySchemaSlug,
													entitySchemaPluginId,
												}),
											),
											pluginIdByKey,
										);
										for (const entity of values) {
											const target = bootstrapMappings.get(entity.id);
											mappings.push({
												id: entity.id,
												inserted: target === undefined,
												destinationId: target ?? (yield* newUuid),
											});
										}
										break;
									}
									case "trackers.ndjson":
									case "integrations.ndjson":
									case "publications.ndjson":
									case "plugin-workspaces.ndjson":
										break;
									case "assistant.ndjson":
										for (const row of rows) {
											mappings.push({ id: row.id, destinationId: yield* newUuid });
										}
										break;
									case "reminders.ndjson": {
										const values = yield* Effect.forEach(rows, (row) =>
											Schema.decodeUnknownEffect(ArchiveReminder)(row.value),
										);
										for (const value of values) {
											mappings.push({ id: value.id, destinationId: yield* newUuid });
										}
										break;
									}
									case "saved-views.ndjson": {
										const values = yield* Effect.forEach(rows, (row) =>
											Schema.decodeUnknownEffect(ArchiveSavedView)(row.value),
										);
										for (const value of values) {
											mappings.push({ id: value.id, destinationId: yield* newUuid });
										}
										break;
									}
									case "fold-values.ndjson":
									case "calendar-source-overrides.ndjson": {
										for (const row of rows) {
											mappings.push({ id: row.id, destinationId: row.id });
										}
										break;
									}
									case "relationships.ndjson": {
										const values = yield* Effect.forEach(rows, (row) =>
											Schema.decodeUnknownEffect(ArchiveRelationship)(row.value),
										);
										for (const value of values) {
											mappings.push({ id: value.id, destinationId: yield* newUuid });
										}
										break;
									}
									case "entity-dependencies.ndjson": {
										const values = yield* Effect.forEach(rows, (row) =>
											Schema.decodeUnknownEffect(ArchiveEntityDependency)(row.value),
										);
										const restoredAt = yield* DateTime.nowAsDate;
										for (const dependency of values) {
											const pluginId =
												dependency.entitySchemaPluginKey === null
													? null
													: pluginIdByKey.get(dependency.entitySchemaPluginKey);
											if (
												pluginId === undefined ||
												(pluginId !== null && !systemIds.has(pluginId))
											) {
												return yield* archiveError(
													"invalid_entry",
													"Backup global dependency requires verified system ownership",
												);
											}
											const provider = yield* resolveProvider(pluginIdByKey, dependency.provider);
											const target = yield* entities.reserveGlobalEntity({
												properties: {},
												scope: "global",
												populatedAt: null,
												name: dependency.name,
												providerId: provider?.id,
												entitySchemaPluginId: pluginId,
												id: EntityId.make(yield* newUuid),
												externalId: dependency.externalId ?? undefined,
												entitySchemaSlug: EntitySchemaSlug.make(dependency.entitySchemaSlug),
												createdAt:
													dependency.kind === "snapshot"
														? parseDate(dependency.createdAt)
														: restoredAt,
												updatedAt:
													dependency.kind === "snapshot"
														? parseDate(dependency.updatedAt)
														: restoredAt,
											});
											mappings.push({
												id: dependency.id,
												destinationId: target.id,
												inserted: target.inserted,
											});
										}
										break;
									}
									case "notification-subscriptions.ndjson": {
										for (const row of rows) {
											mappings.push({ id: row.id, destinationId: row.id });
										}
										break;
									}
								}
								if (mappings.length > 0) {
									yield* staging.setMappings(runId, archiveSectionNamespace(path), mappings);
								}
								return yield* Effect.void;
							}),
						);
					}
				},
			);

			const restoreMetadata = Effect.fn("BackupRestoreWriter.restoreMetadata")(function* (
				userId: UserId,
				runId: BackupRunId,
				metadata: ArchiveMetadata,
				assetLocators: ReadonlyMap<string, AssetLocator>,
				pluginIdByKey: ReadonlyMap<string, string>,
				definitions: DefinitionSnapshot,
			) {
				const release = yield* ServerRelease;
				const privatePlugins = yield* plugins.listPrivateForUser(userId);
				const systemPlugins = yield* plugins.listActiveSystemPlugins();
				const installedPlugins = new Map(
					[...systemPlugins, ...privatePlugins].map((plugin) => [plugin.id, plugin]),
				);
				const pluginKeyById = new Map([...pluginIdByKey].map(([key, id]) => [id, key]));
				const privateKeys = new Set(metadata.privatePlugins.map(({ key }) => key));
				for (const plugin of privatePlugins) {
					const key = pluginKeyById.get(plugin.id);
					if (key !== undefined) {
						privateKeys.add(key);
					}
				}
				const systemPackageIds = new Set(
					systemPlugins.map((plugin) => plugin.manifest.metadata.packageId),
				);
				const batchContext = yield* buildBatchContext(
					runId,
					metadata,
					emptyArchiveRecords(metadata),
					[],
					pluginIdByKey,
					definitions,
					new Map(),
				);
				const rewriteMetadataProperties = (
					properties: Record<string, unknown>,
					propertiesSchema: PropertySchema<unknown>,
				) =>
					Effect.gen(function* () {
						const references = yield* rewritePropertyReferences(
							yield* decodeArchiveJsonObject(properties).pipe(Effect.orDie),
							propertiesSchema,
							batchContext.entityIdMap,
							batchContext.relationshipIdMap,
							(id) => batchContext.eventIdMap.get(id),
						);
						return yield* rewriteManagedAssetLocators(references, propertiesSchema, assetLocators);
					}).pipe(Effect.mapError(archiveReferenceError));
				const installationIdByKey = new Map<string, string>();
				const activations: Array<{
					readonly id: string;
					readonly updatedAt: Date;
					readonly isHidden: boolean;
					readonly healthReason: null | string;
					readonly health: "ready" | "incompatible" | "needs-configuration";
					readonly incompatibilityReason: ArchiveInstallation["incompatibilityReason"];
				}> = [];
				for (const state of metadata.installations) {
					const pluginId = pluginIdByKey.get(state.packageKey);
					const installedPlugin = pluginId ? installedPlugins.get(pluginId) : undefined;
					if (!pluginId || !installedPlugin || installationIdByKey.has(state.packageKey)) {
						return yield* archiveError(
							"invalid_entry",
							"Backup plugin installation mapping is invalid",
						);
					}
					const config = yield* rewriteMetadataProperties(
						yield* decodeArchiveJsonObject(state.config).pipe(Effect.orDie),
						installedPlugin.manifest.configSchema,
					);
					const userSettingsSchema = installedPlugin.manifest.userSettingsSchema;
					const rewrittenUserSettings = yield* rewriteMetadataProperties(
						state.userSettings,
						userSettingsSchema ?? emptyPluginUserSettingsSchema,
					);
					const userSettings = yield* resolveRestoredPluginUserSettings(
						rewrittenUserSettings,
						userSettingsSchema,
					);
					const isSystemPackage = !privateKeys.has(state.packageKey);
					const redactedConfigNeedsConfiguration = isSystemPackage
						? false
						: (yield* validateRestoredProperties(
								config,
								installedPlugin.manifest.configSchema,
								state.configuredSecretPaths,
								state.lifecycleIntent === "needs-configuration" ||
									state.lifecycleIntent === "incompatible",
							)).needsConfiguration;
					const lifecycle = resolveRestoredInstallationLifecycle(
						state,
						installedPlugin.manifest.configSchema,
						redactedConfigNeedsConfiguration,
						isSystemPackage
							? null
							: restoredPrivateIncompatibility(
									metadata.privatePlugins.some(
										(plugin) =>
											plugin.key === state.packageKey && systemPackageIds.has(plugin.packageId),
									),
									installedPlugin.manifest,
									release,
								),
					);
					const restored = yield* installations.restoreState({
						userId,
						config,
						pluginId,
						userSettings,
						isHidden: true,
						health: "installing",
						sortOrder: state.sortOrder,
						isInitialized: state.isInitialized,
						createdAt: parseDate(state.createdAt),
						updatedAt: parseDate(state.updatedAt),
						preserveExistingConfig: isSystemPackage,
						configuredSecretPaths: state.configuredSecretPaths,
						allowMissingRequiredSecrets:
							state.lifecycleIntent === "needs-configuration" ||
							state.lifecycleIntent === "incompatible",
					});
					if (!restored) {
						return yield* archiveError(
							"invalid_entry",
							"Backup plugin installation could not be restored",
						);
					}
					installationIdByKey.set(state.packageKey, restored.id);
					activations.push({
						id: restored.id,
						...lifecycle,
						updatedAt: parseDate(state.updatedAt),
					});
				}
				yield* staging.setMappings(
					runId,
					"installation",
					[...installationIdByKey].map(([id, destinationId]) => ({ id, destinationId })),
				);
				const { name, image, preferences, pluginPublisher } = metadata.profile;
				const reserved =
					pluginPublisher !== null &&
					(yield* reservedPluginPublisherSet(plugins)).has(pluginPublisher);
				if (
					!(yield* auth.setPortableProfile(userId, {
						name,
						image,
						preferences,
						pluginPublisher: reserved ? null : pluginPublisher,
					}))
				) {
					return yield* archiveError("invalid_entry", "Backup user does not exist");
				}
				return { activations, privateKeys, installationIdByKey };
			});

			const restoreDefaultSubscriptions = Effect.fn(
				"BackupRestoreWriter.restoreDefaultSubscriptions",
			)(function* (
				userId: UserId,
				definitions: DefinitionSnapshot,
				pluginIdByKey: ReadonlyMap<string, string>,
				privateKeys: ReadonlySet<string>,
			) {
				const pluginKeyById = new Map([...pluginIdByKey].map(([key, id]) => [id, key]));
				for (const definition of Object.values(definitions.signalSchemas)) {
					const pluginKey = definition.pluginId
						? pluginKeyById.get(definition.pluginId)
						: undefined;
					if (
						definition.catalogState === "active" &&
						definition.pluginId &&
						pluginKey !== undefined &&
						privateKeys.has(pluginKey)
					) {
						yield* automations.insertNotificationSubscription({
							userId,
							metadata: null,
							isActive: true,
							signalSchemaPluginId: definition.pluginId,
							signalSchemaSlug: SignalSchemaSlug.make(definition.slug),
						});
					}
				}
			});

			const finishMetadata = Effect.fn("BackupRestoreWriter.finishMetadata")(function* (
				userId: UserId,
				runId: BackupRunId,
				metadata: ArchiveMetadata,
				pluginIdByKey: ReadonlyMap<string, string>,
				installationIdByKey: ReadonlyMap<string, string>,
				activations: ReadonlyArray<{
					readonly id: string;
					readonly updatedAt: Date;
					readonly isHidden: boolean;
					readonly healthReason: null | string;
					readonly health: "ready" | "incompatible" | "needs-configuration";
					readonly incompatibilityReason: ArchiveInstallation["incompatibilityReason"];
				}>,
			) {
				for (const rule of metadata.profile.rules ?? []) {
					yield* applications.saveRule({
						userId,
						id: rule.id,
						record: { ...rule, revision: 1, outcome: null, channelId: null, state: "uncertain" },
					});
				}
				if (metadata.profile.questions?.length) {
					yield* applications.saveLibrary({
						userId,
						grants: [],
						revision: 1,
						saved: metadata.profile.questions,
					});
				}
				for (const [index, application] of [
					metadata.profile.application,
					...(metadata.profile.additionalApps ?? []),
				].entries()) {
					if (!application) {
						continue;
					}

					const all = [...application.home, ...(application.previousHome ?? [])];
					const optionIds = yield* staging.resolveMappings(
						runId,
						"entity",
						all.map(({ optionId }) => optionId),
					);
					const keys = [
						...application.pagePreferences.map((item) => item.key),
						...(application.selection ?? []),
						...(application.previousSelection ?? []),
					];
					const mappedViews = yield* staging.resolveMappings(
						runId,
						"saved-view",
						keys.filter((key) => key.startsWith("u:")).map((key) => key.slice(2)),
					);
					const mappedLists = yield* staging.resolveMappings(
						runId,
						"entity",
						keys.filter((key) => key.startsWith("c:")).map((key) => key.slice(2)),
					);
					const placementInstallations = new Map(installationIdByKey);
					const remapDestination = Effect.fnUntraced(function* (key: string) {
						const prefix = key.slice(0, 2);
						let mapping = placementInstallations;
						if (prefix === "u:") {
							mapping = mappedViews;
						} else if (prefix === "c:") {
							mapping = mappedLists;
						} else if (prefix !== "v:" && prefix !== "p:") {
							return key;
						}
						const end = prefix === "v:" ? key.lastIndexOf(":") : key.length;
						const id = key.slice(2, end);
						const mapped = mapping.get(id) ?? (yield* newUuid);
						mapping.set(id, mapped);
						return prefix + mapped + key.slice(end);
					});
					const remapSelection = (selection: typeof application.selection) =>
						selection ? Effect.forEach(selection, remapDestination) : Effect.succeed(null);
					const placements = new Map<string, string>();

					const remap = Effect.fnUntraced(function* (home: typeof application.home) {
						return yield* Effect.forEach(
							home,
							Effect.fnUntraced(function* ({ id, action, optionId, ...preset }) {
								const placement = placements.get(id) ?? (yield* newUuid);
								placements.set(id, placement);
								const installationId =
									placementInstallations.get(action.installationId) ?? (yield* newUuid);
								placementInstallations.set(action.installationId, installationId);
								const entityId = optionIds.get(optionId) ?? (yield* newUuid);
								optionIds.set(optionId, entityId);
								return {
									...preset,
									id: placement,
									optionId: entityId,
									action: { ...action, installationId },
								};
							}),
						);
					});
					const remapPresentation = Effect.fnUntraced(function* ({
						forms,
						layout,
					}: typeof application.presentation) {
						return {
							forms: yield* Effect.forEach(forms, (form) =>
								Effect.map(remapDestination(form.key), (key) => ({ ...form, key })),
							),
							layout: layout && {
								...layout,
								pages: yield* remapSelection(layout.pages),
								actions: yield* remapSelection(layout.actions),
								summaries: yield* remapSelection(layout.summaries),
							},
						};
					});
					yield* applications.save({
						userId,
						revision: 1,
						isDefault: index === 0,
						home: yield* remap(application.home),
						selection: yield* remapSelection(application.selection),
						origin: index === 0 ? null : (application.origin ?? null),
						presentation: yield* remapPresentation(application.presentation),
						previousSelection: yield* remapSelection(application.previousSelection),
						pinnedActions: yield* Effect.forEach(application.pinnedActions, remapDestination),
						previousHome:
							application.previousHome === null ? null : yield* remap(application.previousHome),
						id:
							index === 0
								? userId
								: "app-" + sha256Base64Url(stableStringify([userId, runId, index])),
						previousPinnedActions: yield* Effect.forEach(
							application.previousPinnedActions,
							remapDestination,
						),
						previousPresentation: application.previousPresentation
							? yield* remapPresentation(application.previousPresentation)
							: null,
						settings: application.settings
							? { ...application.settings, readOnly: index !== 0 && application.settings.readOnly }
							: null,
						pagePreferences: yield* Effect.forEach(application.pagePreferences, (item) =>
							Effect.map(remapDestination(item.key), (key) => ({ ...item, key })),
						),
					});
				}
				const customIds = yield* staging.resolveMappings(
					runId,
					"saved-view",
					metadata.installations.flatMap((state) =>
						state.homeSavedView?.kind === "custom" ? [state.homeSavedView.savedViewId] : [],
					),
				);
				for (const state of metadata.installations) {
					if (state.homeSavedView === null) {
						continue;
					}
					const installationId = installationIdByKey.get(state.packageKey);
					const reference = yield* restoredSavedViewReference(
						state.homeSavedView,
						pluginIdByKey,
						customIds,
						"home saved view",
					);
					if (
						!installationId ||
						!(yield* installations.setHomeSavedView(userId, installationId, reference))
					) {
						return yield* archiveError(
							"invalid_entry",
							"Backup installation home saved view could not be restored",
						);
					}
				}
				for (const activation of activations) {
					if (!(yield* installations.activateRestored(activation))) {
						return yield* archiveError(
							"invalid_entry",
							"Backup plugin installation could not be activated",
						);
					}
				}
				return yield* Effect.void;
			});

			const restoreFoldValues = Effect.fn("BackupRestoreWriter.restoreFoldValues")(function* (
				userId: UserId,
				runId: BackupRunId,
				values: ReadonlyArray<ArchiveFoldValue>,
				pluginIdByKey: ReadonlyMap<string, string>,
			) {
				for (const value of values) {
					const pluginId = pluginIdByKey.get(value.pluginKey);
					if (pluginId === undefined) {
						continue;
					}
					const tokens = [...foldValueTokens(value.value)];
					const entityIds = yield* staging.resolveMappings(runId, "entity", [
						value.entityId,
						...tokens,
					]);
					const eventIds = yield* staging.resolveMappings(runId, "event", tokens);
					const entityId = entityIds.get(value.entityId);
					if (entityId === undefined) {
						return yield* archiveError(
							"invalid_entry",
							"Backup fold value entity mapping is incomplete",
						);
					}
					yield* folds.insertMany([
						{
							userId,
							pluginId,
							kind: "absorbed",
							targetId: entityId,
							subjectEntityId: entityId,
							value: { value: value.value, ids: Object.fromEntries([...entityIds, ...eventIds]) },
						},
					]);
				}
				return yield* Effect.void;
			});

			const restoreArchive = Effect.fn("BackupRestoreWriter.restoreArchive")(function* (
				userId: UserId,
				runId: BackupRunId,
				metadata: ArchiveMetadata,
				pluginIdByKey: ReadonlyMap<string, string>,
				definitions: DefinitionSnapshot,
				assetLocators: ReadonlyMap<string, AssetLocator>,
				blobs: ReadonlyMap<string, ValidatedArchiveBinary> = new Map(),
			) {
				yield* database.requireTransaction;
				yield* allocateArchiveMappings(userId, runId, pluginIdByKey);
				const restoredMetadata = yield* restoreMetadata(
					userId,
					runId,
					metadata,
					assetLocators,
					pluginIdByKey,
					definitions,
				);
				yield* restoreDefaultSubscriptions(
					userId,
					definitions,
					pluginIdByKey,
					restoredMetadata.privateKeys,
				);
				for (const path of STREAMED_SECTION_PATHS) {
					if (path === "plugin-workspaces.ndjson") {
						continue;
					}
					yield* forEachStagePage(runId, path, (rows) =>
						Effect.gen(function* () {
							if (path === "trackers.ndjson") {
								const trackerDefinitions = [...(yield* applications.list(userId))];
								const invalid = () =>
									archiveError("invalid_entry", "Invalid personal tracker record", path);
								for (const row of rows) {
									const value = yield* Schema.decodeUnknownEffect(ArchiveTrackerRecord)(row.value);
									if (value.revision < 1) {
										return yield* invalid();
									}
									if (value.kind === "note") {
										const { scope, title, fields, answers, revision } = value;
										if (
											value.id !== scope + "|" + value.target ||
											!validFields(fields) ||
											!validAnswers({ fields }, answers, undefined, true)
										) {
											return yield* invalid();
										}
										let target = value.target;
										if (target) {
											const kind = target.startsWith("item:") ? "item" : "event";
											if (!target.startsWith(kind + ":")) {
												return yield* invalid();
											}
											const id = target.slice(kind.length + 1);
											const mapped = (yield* staging.resolveMappings(
												runId,
												kind === "item" ? "entity" : "event",
												[id],
											)).get(id);
											if (mapped) {
												const actual = yield* applications.targetRow(userId, { kind, id: mapped });
												if (
													actual &&
													(kind === "item" ? actual.itemScope : actual.eventScope) !== scope
												) {
													return yield* invalid();
												}
											}
											target = kind + ":" + (mapped ?? (yield* newUuid));
										}
										yield* applications.saveNote({
											scope,
											title,
											target,
											userId,
											fields,
											answers,
											revision,
											followUp: value.followUp,
											occurredAt: parseDate(value.occurredAt),
										});
									} else if (value.kind === "definition") {
										const { kind: _kind, ...definition } = value;
										if (
											!validDesign(
												{ retired: false, design: definition, expectedRevision: 0 },
												trackerDefinitions,
											)
										) {
											return yield* invalid();
										}
										yield* applications.define(userId, definition);
										trackerDefinitions.push(definition);
									} else if (value.kind === "item") {
										const { kind: _kind, ...item } = value;
										if (
											!trackerDefinitions.some((d) => d.itemTypeId === item.itemTypeId) ||
											(yield* applications.item(userId, item.id))
										) {
											return yield* invalid();
										}
										yield* applications.saveItem({ ...item, userId });
									} else {
										const { photos, kind: _kind, ...entry } = value;
										const ids = photoIds(entry.answers);
										if (
											!validLocalDate(entry.localDate) ||
											ids.length !== photos.length ||
											photos.some((photo, index) => ids[index] !== photo.id)
										) {
											return yield* invalid();
										}
										for (const [field, answer] of Object.entries(entry.answers)) {
											if (
												typeof answer !== "object" ||
												!("kind" in answer) ||
												answer.kind !== "links"
											) {
												continue;
											}
											const eventIds = answer.entries
												.filter((link) => link.key.startsWith("e:"))
												.map((link) => link.key.slice(2));
											if (!eventIds.length) {
												continue;
											}
											const mapped = yield* staging.resolveMappings(runId, "event", eventIds);
											entry.answers = {
												...entry.answers,
												[field]: {
													...answer,
													entries: answer.entries.map((link) =>
														link.key.startsWith("e:")
															? {
																	title: link.title,
																	key: "e:" + (mapped.get(link.key.slice(2)) ?? link.key.slice(2)),
																}
															: link,
													),
												},
											};
										}
										const definition = trackerDefinitions.find((d) => d.id === entry.trackerId);
										const parent = yield* applications.item(userId, entry.itemId);
										if (
											!definition ||
											parent?.itemTypeId !== definition.itemTypeId ||
											!validAnswers(definition, entry.answers, undefined, true) ||
											(yield* applications.entry(userId, entry.id))
										) {
											return yield* invalid();
										}
										yield* applications.saveEntry({
											...entry,
											userId,
											itemTypeId: definition.itemTypeId,
											createdAt: parseDate(entry.createdAt),
											occurredAt: parseDate(entry.occurredAt),
										});
										const readPhoto = Effect.fnUntraced(function* (hash: string, max: number) {
											const blob = blobs.get(hash);
											if (!blob || blob.size > max) {
												return yield* invalid();
											}
											const data = Buffer.alloc(blob.size);
											let offset = 0;
											yield* Stream.runForEach(blob.stream, (chunk) =>
												Effect.gen(function* () {
													if (offset + chunk.length > data.length) {
														return yield* invalid();
													}
													data.set(chunk, offset);
													offset += chunk.length;
													return yield* Effect.void;
												}),
											);
											if (offset !== data.length || sha256Hex(data) !== hash) {
												return yield* invalid();
											}
											return data.toString("base64");
										});
										for (const photo of photos) {
											const original = yield* readPhoto(photo.original, 5242880);
											const thumbnail = yield* readPhoto(photo.thumbnail, 262144);
											const upload = { ...photo, original, thumbnail };
											if (
												!validPhoto(upload) ||
												!(yield* applications.putPhoto(userId, upload, entry.id)).length
											) {
												return yield* invalid();
											}
										}
									}
								}
								return yield* Effect.void;
							}
							if (path === "assistant.ndjson") {
								for (const row of rows) {
									const value = yield* Schema.decodeUnknownEffect(ArchiveAssistantRecord)(
										row.value,
									);
									const refs = assistantReferences(value);
									const assistantIds = yield* staging.resolveMappings(runId, "assistant", [
										row.id,
										...refs.filter((ref) => ref.namespace === "assistant").map((ref) => ref.id),
									]);
									yield* restoreAssistantRecord(userId, value, assistantIds);
								}
								return yield* Effect.void;
							}
							let records: ArchiveRecords;
							let events: ReadonlyArray<ArchiveEvent> = [];
							switch (path) {
								case "events.ndjson": {
									events = yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchiveEvent)(row.value),
									);
									records = emptyArchiveRecords(metadata);
									break;
								}
								case "entities.ndjson": {
									const values = yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchiveUserEntity)(row.value),
									);
									records = emptyArchiveRecords(metadata, { entities: values });
									break;
								}
								case "reminders.ndjson": {
									const values = yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchiveReminder)(row.value),
									);
									records = emptyArchiveRecords(metadata, { reminders: values });
									break;
								}
								case "fold-values.ndjson": {
									const values = yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchiveFoldValue)(row.value),
									);
									return yield* restoreFoldValues(userId, runId, values, pluginIdByKey);
								}
								case "saved-views.ndjson": {
									const values = yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchiveSavedView)(row.value),
									);
									records = emptyArchiveRecords(metadata, { savedViews: values });
									break;
								}
								case "integrations.ndjson": {
									const values = yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchiveIntegration)(row.value),
									);
									records = emptyArchiveRecords(metadata, { integrations: values });
									break;
								}
								case "publications.ndjson": {
									const values = yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchivePublication)(row.value),
									);
									records = emptyArchiveRecords(metadata, { publications: values });
									break;
								}
								case "relationships.ndjson": {
									const values = yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchiveRelationship)(row.value),
									);
									records = emptyArchiveRecords(metadata, { relationships: values });
									break;
								}
								case "entity-dependencies.ndjson": {
									const values = yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchiveEntityDependency)(row.value),
									);
									records = emptyArchiveRecords(metadata, { entityDependencies: values });
									break;
								}
								case "calendar-source-overrides.ndjson": {
									const values = yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchiveCalendarSourceOverride)(row.value),
									);
									records = emptyArchiveRecords(metadata, { calendarSourceOverrides: values });
									break;
								}
								case "notification-subscriptions.ndjson": {
									const values = yield* Effect.forEach(rows, (row) =>
										Schema.decodeUnknownEffect(ArchiveNotificationSubscription)(row.value),
									);
									records = emptyArchiveRecords(metadata, { notificationSubscriptions: values });
									break;
								}
							}
							const context = yield* buildBatchContext(
								runId,
								metadata,
								records,
								events,
								pluginIdByKey,
								definitions,
								restoredMetadata.installationIdByKey,
							);
							return yield* restoreRecordBatch(
								userId,
								records,
								events,
								assetLocators,
								pluginIdByKey,
								definitions,
								context,
								blobs,
							);
						}),
					);
				}
				yield* groups
					.validateHistorical(
						userId,
						Object.values(definitions.entitySchemas).flatMap((entity) =>
							Object.values(entity.eventSchemas).flatMap((event) =>
								event.eventGroup === undefined
									? []
									: [
											{
												eventGroup: event.eventGroup,
												eventSchemaSlug: EventSchemaSlug.make(event.slug),
												entitySchemaSlug: EntitySchemaSlug.make(entity.slug),
												pluginId: event.pluginId === null ? null : PluginId.make(event.pluginId),
											},
										],
							),
						),
					)
					.pipe(
						Effect.mapError((error) =>
							error._tag === "EventBadRequest"
								? archiveError(
										"invalid_entry",
										"Event group constraints are invalid",
										"events.ndjson",
									)
								: error,
						),
					);
				yield* finishMetadata(
					userId,
					runId,
					metadata,
					pluginIdByKey,
					restoredMetadata.installationIdByKey,
					restoredMetadata.activations,
				);
			});

			/** The archive's plugin workspaces, each with its draft's files. */
			const archivedWorkspaces = (
				runId: BackupRunId,
				metadata: ArchiveMetadata,
				blobs: ReadonlyMap<string, ValidatedArchiveBinary>,
			) =>
				Stream.paginate<
					string | undefined,
					Effect.Success<ReturnType<typeof staging.listRecords>>[number],
					Effect.Error<ReturnType<typeof staging.listRecords>>
				>(undefined, (afterId) =>
					Effect.map(staging.listRecords(runId, "plugin-workspaces.ndjson", afterId), (rows) => {
						const last = rows.at(-1);
						return [rows, last === undefined ? Option.none() : Option.some(last.id)] as const;
					}),
				).pipe(
					Stream.mapEffect((row) =>
						Effect.flatMap(Schema.decodeUnknownEffect(ArchivePluginDraft)(row.value), (workspace) =>
							readArchivedWorkspace(workspace, metadata, blobs),
						),
					),
				);

			return {
				preflight,
				stageArchive,
				restoreArchive,
				preflightArchive,
				archivedWorkspaces,
				assertRequiredPlugins,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(ApplicationsRepository.layer),
	);
}
