import { unknownToMessage } from "@ryot-io/contract/errors";
import type { AssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import { BackupBadRequest } from "@ryot-io/contract/modules/backups/schemas";
import { INTEGRATION_LIMITS } from "@ryot-io/contract/modules/integrations/schemas";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { pluginManifestCompatibility } from "@ryot-io/contract/modules/plugins/manifest-upgrade";
import {
	definitionKey,
	definitionOwner,
	identityTupleKey,
	pluginPackageKey,
} from "@ryot-io/contract/modules/plugins/references";
import type { PluginInstallationIncompatibilityReason } from "@ryot-io/contract/modules/plugins/schemas";
import { resolvePluginUserSettings } from "@ryot-io/contract/modules/plugins/user-settings";
import {
	type BackupRunId,
	EntityId,
	EntitySchemaSlug,
	EventSchemaSlug,
	IntegrationWebhookToken,
	PluginId,
	RelationshipId,
	RelationshipSchemaSlug,
	SignalSchemaSlug,
	type UserId,
} from "@ryot-io/contract/schema/brands";
import { isJsonObject } from "@ryot-io/contract/schema/json";
import type {
	AppPropertyDefinition,
	PropertySchema,
} from "@ryot-io/contract/schema/property-schema";
import { parsePropertyValues } from "@ryot-io/contract/schema/property-values";
import {
	buildDefinitionSnapshot,
	type DefinitionSnapshot,
	definitionSourceFromSnapshot,
} from "@ryot-io/definitions/snapshot";
import { mergeManifestDefinitions } from "@ryot-io/definitions/source";
import { sha256Base64Url, sha256Hex } from "@ryot-io/ts-utils/crypto";
import { encodeUnknownJson, jsonValueEquals, stableStringify } from "@ryot-io/ts-utils/json";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
import { Context, DateTime, Effect, Layer, Schema, Stream } from "effect";
import { SecureRandom } from "effect/crypto";

import { managedAssetLocatorKey } from "#lib/domain/managed-asset-locators";
import { makeManagedAssetReferenceLocker } from "#lib/domain/managed-asset-writes";
import { AuthRepository } from "#modules/accounts/auth/repository";
import { validPhoto } from "#modules/applications/journal-photos";
import { ApplicationsRepository } from "#modules/applications/repository";
import {
	photoIds,
	validAnswers,
	validDesign,
	validLocalDate,
} from "#modules/applications/tracker-values";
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
import { makeEventGroupConstraints } from "#modules/events/event-group-constraints";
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
import { makeAccountAdmission } from "#modules/mutations/account-admission";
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
import { draftReferences, remapDraft } from "#modules/publishing/references";
import { makePublishingRepository } from "#modules/publishing/repository";
import { RelationshipsRepository } from "#modules/relationships/repository";
import { RemindersRepository } from "#modules/reminders/repository";
import { ServerRelease } from "#platform/build-info";
import { DatabaseSession } from "#platform/db/session";
import type { reminder } from "#schema/tables/reminders";
import type { entityTranslation } from "#schema/tables/translations";

import type { ValidatedArchiveBinary } from "../archive/archive";
import { archiveError } from "../archive/error";
import {
	collectMetadataPluginKeys,
	rewriteEventReferences,
	rewriteRelationshipReferences,
} from "../archive/references";
import {
	ARCHIVE_CODECS,
	type ArchiveCalendarSourceOverride,
	ArchiveEntityDependency,
	type ArchiveEvent,
	type ArchiveFoldValue,
	type ArchiveInstallation,
	type ArchiveIntegration,
	type ArchiveNotificationSubscription,
	archivePluginDefinitionContract,
	type ArchiveRelationship,
	type ArchiveReminder,
	ArchiveRequiredPlugin,
	ArchiveUserEntity,
	decodeArchiveJsonObject,
} from "../archive/schemas";
import {
	type ArchiveMetadata,
	type ArchiveSectionReader,
	type ArchiveSectionRecord,
	type ArchiveSections,
	STREAMED_SECTION_PATHS,
	type StreamedSectionPath,
} from "../archive/sections";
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

const invalidTrackerRecord = () =>
	archiveError("invalid_entry", "Invalid personal tracker record", "trackers.ndjson");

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

type ArchiveReference = {
	readonly targetId: string;
	readonly required: boolean;
	readonly targetNamespace: "event" | "entity" | "reminder" | "relationship" | "installation";
};

const directReference = (
	targetNamespace: ArchiveReference["targetNamespace"],
	targetId: null | string,
): ArchiveReference[] => (targetId === null ? [] : [{ targetId, required: true, targetNamespace }]);

const collectPropertyReferences = (
	properties: unknown,
	schema: undefined | PropertySchema<unknown>,
) => {
	const references: ArchiveReference[] = [];
	const visit = (definition: AppPropertyDefinition<unknown>, value: unknown) => {
		if (
			definition.type === "string" &&
			definition.reference &&
			definition.reference.kind !== "entity-source" &&
			typeof value === "string"
		) {
			references.push({
				targetId: value,
				required: definition.reference.required === true,
				targetNamespace: propertyReferenceNamespaces[definition.reference.kind],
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
	if (schema && isObjectRecord(properties)) {
		for (const [key, definition] of Object.entries(schema.fields)) {
			visit(definition, properties[key]);
		}
	}
	return references;
};

const propertyReferenceNamespaces = {
	"event-id": "event",
	"entity-id": "entity",
	"relationship-id": "relationship",
} as const;

const archiveSchemas = (
	definitions: DefinitionSnapshot,
	pluginIdByKey: ReadonlyMap<string, string>,
) => {
	const key = (kind: string, slug: string, plugin: null | string) => {
		const id = plugin === null ? null : pluginIdByKey.get(plugin);
		return id === undefined ? "" : definitionKey(kind, definitionOwner(id), slug);
	};
	return {
		entity: (value: ArchiveEntityIdentity) =>
			definitions.entitySchemas[key("entity", value.entitySchemaSlug, value.entitySchemaPluginKey)],
		signal: (value: ArchiveNotificationSubscription) =>
			definitions.signalSchemas[key("signal", value.signalSchemaSlug, value.signalSchemaPluginKey)],
		relationship: (value: ArchiveRelationship) =>
			definitions.relationshipSchemas[
				key("relationship", value.relationshipSchemaSlug, value.relationshipSchemaPluginKey)
			],
	};
};

const archiveReferences = (
	schemas: ReturnType<typeof archiveSchemas>,
	manifests: ReadonlyMap<string, PluginManifest>,
) => ({
	foldValue: (value: ArchiveFoldValue) => directReference("entity", value.entityId),
	entity: (value: ArchiveUserEntity) =>
		collectPropertyReferences(value.properties, schemas.entity(value)?.propertiesSchema),
	subscription: (value: ArchiveNotificationSubscription) =>
		collectPropertyReferences(value.metadata, schemas.signal(value)?.propertiesSchema),
	reminder: (value: ArchiveReminder) => [
		...directReference("entity", value.entityId),
		...directReference("entity", value.parentEntityId),
		...directReference("reminder", value.replacementId),
	],
	relationship: (value: ArchiveRelationship) => [
		...directReference("entity", value.sourceEntityId),
		...directReference("entity", value.targetEntityId),
		...collectPropertyReferences(value.properties, schemas.relationship(value)?.propertiesSchema),
	],
	installation: (value: ArchiveInstallation) => {
		const manifest = manifests.get(value.packageKey);
		return [
			...collectPropertyReferences(value.config, manifest?.configSchema),
			...collectPropertyReferences(value.userSettings, manifest?.userSettingsSchema),
		];
	},
	event: (value: ArchiveEvent, endpoint?: ArchiveEntityIdentity) => [
		...directReference("entity", value.entityId),
		...directReference("entity", value.sessionEntityId),
		...collectPropertyReferences(
			value.properties,
			endpoint && schemas.entity(endpoint)?.eventSchemas[value.eventSchemaSlug]?.propertiesSchema,
		),
	],
	integration: (value: ArchiveIntegration) => [
		...directReference("installation", value.packageKey),
		...collectPropertyReferences(
			value.providerSpecifics,
			resolveIntegrationSettingsSchema(
				value,
				value.packageKey === null
					? undefined
					: manifests.get(value.packageKey)?.integrationProviders,
			),
		),
	],
	dependency: (value: ArchiveEntityDependency) => {
		if (value.kind !== "snapshot") {
			return [];
		}
		const schema = schemas.entity(value)?.propertiesSchema;
		return [
			...collectPropertyReferences(value.properties, schema),
			...value.translations.flatMap(({ properties }) =>
				collectPropertyReferences(properties, schema),
			),
		];
	},
});

const sectionCodecs: { [P in StreamedSectionPath]: Schema.Decoder<ArchiveSectionRecord<P>> } =
	ARCHIVE_CODECS;

const eventEndpoints = (event: ArchiveEvent) =>
	event.sessionEntityId === null ? [event.entityId] : [event.entityId, event.sessionEntityId];

const archiveSectionNamespaces = {
	"events.ndjson": "event",
	"entities.ndjson": "entity",
	"reminders.ndjson": "reminder",
	"fold-values.ndjson": "fold-value",
	"integrations.ndjson": "integration",
	"shared-pages.ndjson": "shared-page",
	"trackers.ndjson": "personal-tracker",
	"relationships.ndjson": "relationship",
	"entity-dependencies.ndjson": "entity",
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
		const order = ["definition", "item", "entry"].indexOf(String(value["kind"]));
		return order + ":" + String(value["id"]);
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
	integration: ArchiveIntegration,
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
	ArchiveUserEntity,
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

const assertDependencySchemaOwnership = Effect.fn(function* (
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

type ArchiveEntityIdentity = Pick<
	ArchiveUserEntity,
	"id" | "entitySchemaSlug" | "entitySchemaPluginKey"
>;

const makeProvenanceValidators = (
	metadata: ArchiveMetadata,
	pluginIdByKey: ReadonlyMap<string, string>,
	definitions: DefinitionSnapshot,
	requiredPlugins: ReadonlyArray<ArchiveRequiredPlugin>,
) => {
	const privateManifests = new Map(
		metadata.privatePlugins.map(({ key, manifest }) => [key, manifest]),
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
	const contracts = new Map([
		...privateManifests,
		...requiredPlugins.map(
			(plugin) =>
				[
					pluginPackageKey({ scope: "system", packageId: plugin.packageId }),
					plugin.definitionContract,
				] as const,
		),
	]);
	const assertDeclared = Effect.fnUntraced(function* (...keys: ReadonlyArray<null | string>) {
		for (const key of keys) {
			if (key !== null && !pluginIdByKey.has(key)) {
				return yield* archiveError(
					"invalid_entry",
					`Backup references undeclared plugin key '${key}'`,
				);
			}
		}
		return yield* Effect.void;
	});
	const assertProvider = Effect.fn(function* (
		provider: null | { readonly pluginKey: string; readonly providerSlug: string },
		schemaKey: null | string,
		schemaSlug: string,
	) {
		if (provider) {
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

	const validateMetadata = Effect.fnUntraced(function* () {
		yield* assertDeclared(...collectMetadataPluginKeys(metadata));
		for (const plugin of metadata.privatePlugins) {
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
		for (const installation of metadata.installations) {
			const privateManifest = privateManifests.get(installation.packageKey);
			if (privateManifest) {
				yield* validateRestoredProperties(
					installation.config,
					privateManifest.configSchema,
					installation.configuredSecretPaths,
					installation.lifecycleIntent === "needs-configuration" ||
						installation.lifecycleIntent === "incompatible",
				).pipe(Effect.mapError((error) => archiveError("invalid_entry", error.message)));
			}
			yield* resolveRestoredPluginUserSettings(
				installation.userSettings,
				contracts.get(installation.packageKey)?.userSettingsSchema,
			);
		}
		return yield* Effect.void;
	});
	const validateIntegration = Effect.fnUntraced(function* (integration: ArchiveIntegration) {
		yield* assertDeclared(integration.packageKey);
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
		yield* validateIntegrationSettings(integration, integration.providerSpecifics, settingsSchema);
		return yield* Effect.void;
	});
	const validateEntity = Effect.fnUntraced(function* (entity: ArchiveUserEntity) {
		yield* assertDeclared(entity.entitySchemaPluginKey, entity.provider?.pluginKey ?? null);
		const schema =
			definitions.entitySchemas[
				yield* definition("entity", entity.entitySchemaSlug, entity.entitySchemaPluginKey)
			];
		yield* assertOwner(entity.entitySchemaPluginKey, schema, "entity schema");
		yield* assertProvider(entity.provider, entity.entitySchemaPluginKey, entity.entitySchemaSlug);
		if (entity.provider !== null && !privateManifests.has(entity.provider.pluginKey)) {
			return yield* archiveError(
				"invalid_entry",
				"Backup user entity cannot use a system provider",
			);
		}
		if (schema) {
			yield* validateProperties(entity.properties, schema.propertiesSchema, "Entity properties");
		}
		return yield* Effect.void;
	});
	const validateDependency = Effect.fnUntraced(function* (dependency: ArchiveEntityDependency) {
		yield* assertDeclared(
			dependency.entitySchemaPluginKey,
			dependency.provider?.pluginKey ?? null,
			dependency.identity.kind === "unmanaged" ? null : dependency.identity.pluginKey,
		);
		if (
			dependency.entitySchemaPluginKey !== null &&
			privateManifests.has(dependency.entitySchemaPluginKey)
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
		return yield* Effect.void;
	});
	const validateRelationship = Effect.fnUntraced(function* (
		relationship: ArchiveRelationship,
		endpointEntities: ReadonlyMap<string, ArchiveEntityIdentity>,
	) {
		yield* assertDeclared(relationship.relationshipSchemaPluginKey);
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
				const endpoint = endpointEntities.get(id);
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
		return yield* Effect.void;
	});
	const validateOverride = Effect.fnUntraced(function* (override: ArchiveCalendarSourceOverride) {
		yield* assertDeclared(override.pluginKey);
		yield* assertOwner(
			override.pluginKey,
			definitions.calendarSources[
				yield* definition("calendar-source", override.slug, override.pluginKey)
			],
			"calendar source",
		);
	});
	const validateSubscription = Effect.fnUntraced(function* (
		subscription: ArchiveNotificationSubscription,
	) {
		yield* assertDeclared(subscription.signalSchemaPluginKey);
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
	});
	const validateEvent = Effect.fnUntraced(function* (
		value: ArchiveEvent,
		endpointEntities: ReadonlyMap<string, ArchiveEntityIdentity>,
	) {
		const endpoint = endpointEntities.get(value.entityId);
		if (
			!endpoint ||
			(value.sessionEntityId !== null && !endpointEntities.has(value.sessionEntityId))
		) {
			return yield* archiveError(
				"invalid_entry",
				"Backup event session references an unknown entity",
			);
		}
		const schemaKey = yield* definition(
			"entity",
			endpoint.entitySchemaSlug,
			endpoint.entitySchemaPluginKey,
		);
		const eventDefinition =
			definitions.entitySchemas[schemaKey]?.eventSchemas[value.eventSchemaSlug];
		yield* assertOwner(value.eventSchemaPluginKey, eventDefinition, "event schema");
		if (eventDefinition) {
			yield* validateProperties(
				value.properties,
				eventDefinition.propertiesSchema,
				"Event properties",
			);
		}
		return yield* Effect.void;
	});
	return {
		validateMetadata,
		event: validateEvent,
		entity: validateEntity,
		override: validateOverride,
		dependency: validateDependency,
		integration: validateIntegration,
		relationship: validateRelationship,
		subscription: validateSubscription,
	};
};

type RestoredEvent = Parameters<EventsRepository["Service"]["insertMany"]>[0][number] & {
	readonly id: string;
	readonly references: ReadonlyArray<EventPropertyReference>;
};

export class BackupRestoreWriter extends Context.Service<BackupRestoreWriter>()(
	"@ryot-io/kernel-backend/modules/backups/restore/writer/BackupRestoreWriter",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const newUuid = (yield* SecureRandom.SecureRandom).uuidV4();
			const assetReferences = yield* makeManagedAssetReferenceLocker;
			const auth = yield* AuthRepository;
			const applications = yield* ApplicationsRepository;
			const publishing = yield* makePublishingRepository;
			const folds = yield* FoldMarks;
			const eventRepository = yield* EventsRepository;
			const reminders = yield* RemindersRepository;
			const automations = yield* AutomationsRepository;
			const integrations = yield* IntegrationsRepository;
			const translations = yield* TranslationsRepository;
			const relationships = yield* RelationshipsRepository;
			const calendarSources = yield* CalendarSourcesRepository;
			const installations = yield* PluginInstallationRepository;
			const staging = yield* BackupStaging;
			const plugins = yield* PluginRepository;
			const entities = yield* EntitiesRepository;
			const groups = yield* makeEventGroupConstraints;
			const admission = yield* makeAccountAdmission;

			const assertRequiredPlugins = Effect.fn("BackupRestoreWriter.assertRequiredPlugins")(
				function* (required: ReadonlyArray<ArchiveRequiredPlugin>) {
					return yield* resolveRequiredPluginIds(
						required,
						yield* plugins.listActiveSystemPlugins(),
					);
				},
			);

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

			type StagedRow = Effect.Success<ReturnType<typeof staging.listRecords>>[number];
			type StagedPage<P extends StreamedSectionPath> = ReadonlyArray<
				Omit<StagedRow, "value"> & { readonly value: ArchiveSectionRecord<P> }
			>;
			const forEachRecordPage = <P extends StreamedSectionPath, E, R>(
				runId: BackupRunId,
				path: P,
				visit: (rows: StagedPage<P>) => Effect.Effect<void, E, R>,
			) => {
				const decode = Schema.decodeUnknownEffect(sectionCodecs[path]);
				return forEachStagePage(runId, path, (rows) =>
					Effect.gen(function* () {
						const page = yield* Effect.forEach(rows, (row) =>
							Effect.map(decode(row.value), (value) => ({ ...row, value })),
						);
						yield* visit(page);
					}),
				);
			};

			const readEndpoints = Effect.fnUntraced(function* (
				runId: BackupRunId,
				ids: ReadonlyArray<string>,
			) {
				const endpoints = yield* staging.getEntityIdentities(runId, [...new Set(ids)]);
				return new Map(endpoints.map((endpoint) => [endpoint.id, endpoint]));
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
						let dependencyIdentityBatch: Array<{ readonly id: string; readonly value: unknown }> =
							[];
						const auxiliaryNamespace = "entity-translation";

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
								const id = sectionRecordId(path, value);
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

			const collectArchiveReferences = Effect.fnUntraced(function* (
				runId: BackupRunId,
				metadata: ArchiveMetadata,
				pluginIdByKey: ReadonlyMap<string, string>,
				definitions: DefinitionSnapshot,
			) {
				const manifests = new Map(
					metadata.privatePlugins.map(({ key, manifest }) => [key, manifest]),
				);
				const system = new Map(
					(yield* plugins.listActiveSystemPlugins()).map(({ id, manifest }) => [id, manifest]),
				);
				for (const [key, id] of pluginIdByKey) {
					const manifest = system.get(id);
					if (manifest && !manifests.has(key)) {
						manifests.set(key, manifest);
					}
				}
				const references = archiveReferences(archiveSchemas(definitions, pluginIdByKey), manifests);
				const stageReferences = Effect.fnUntraced(function* (
					sourceNamespace: string,
					rows: ReadonlyArray<{
						readonly id: string;
						readonly references: ReadonlyArray<ArchiveReference>;
					}>,
				) {
					const requiredReferences = rows.flatMap(({ id, references: targets }) =>
						targets.flatMap(({ required, ...target }) =>
							required ? [{ ...target, sourceId: id, sourceNamespace }] : [],
						),
					);
					for (
						let offset = 0;
						offset < requiredReferences.length;
						offset += BACKUP_STAGE_BATCH_SIZE
					) {
						yield* staging.addReferences(
							runId,
							requiredReferences.slice(offset, offset + BACKUP_STAGE_BATCH_SIZE),
						);
					}
				});
				const stage = <P extends StreamedSectionPath>(
					path: P,
					collect: (value: ArchiveSectionRecord<P>) => ReadonlyArray<ArchiveReference>,
				) =>
					forEachRecordPage(runId, path, (rows) =>
						stageReferences(
							archiveSectionNamespace(path),
							rows.map(({ id, value }) => ({ id, references: collect(value) })),
						),
					);
				yield* stageReferences(
					"installation",
					metadata.installations.map((value) => ({
						id: value.packageKey,
						references: references.installation(value),
					})),
				);
				yield* stage("entities.ndjson", references.entity);
				yield* stage("entity-dependencies.ndjson", references.dependency);
				yield* stage("relationships.ndjson", references.relationship);
				yield* forEachRecordPage(runId, "events.ndjson", (rows) =>
					Effect.gen(function* () {
						const endpoints = yield* readEndpoints(
							runId,
							rows.map(({ value }) => value.entityId),
						);
						yield* stageReferences(
							"event",
							rows.map(({ id, value }) => ({
								id,
								references: references.event(value, endpoints.get(value.entityId)),
							})),
						);
					}),
				);
				yield* stage("fold-values.ndjson", references.foldValue);
				yield* stage("reminders.ndjson", references.reminder);
				yield* stage("integrations.ndjson", references.integration);
				yield* stage("notification-subscriptions.ndjson", references.subscription);
			});

			const preflightArchive = Effect.fn("BackupRestoreWriter.preflightArchive")(function* (
				runId: BackupRunId,
				metadata: ArchiveMetadata,
				pluginIdByKey: ReadonlyMap<string, string>,
				definitions: DefinitionSnapshot,
				required: ReadonlyArray<ArchiveRequiredPlugin>,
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
				const contexts = [
					makeProvenanceValidators(metadata, pluginIdByKey, archivedDefinitions, required),
					makeProvenanceValidators(metadata, pluginIdByKey, definitions, currentContracts),
				];
				for (const context of contexts) {
					yield* context.validateMetadata();
				}
				type Validator = (typeof contexts)[number];
				const validate = <P extends StreamedSectionPath, E, R>(
					path: P,
					check: (
						context: Validator,
						value: ArchiveSectionRecord<P>,
						endpoints: ReadonlyMap<string, ArchiveEntityIdentity>,
					) => Effect.Effect<void, E, R>,
					endpointIds?: (value: ArchiveSectionRecord<P>) => ReadonlyArray<string>,
				) =>
					forEachRecordPage(runId, path, (rows) =>
						Effect.gen(function* () {
							const endpoints = endpointIds
								? yield* readEndpoints(
										runId,
										rows.flatMap(({ value }) => endpointIds(value)),
									)
								: new Map<string, ArchiveEntityIdentity>();
							for (const context of contexts) {
								for (const { value } of rows) {
									yield* check(context, value, endpoints);
								}
							}
						}),
					);
				yield* validate("entities.ndjson", (context, value) => context.entity(value));
				yield* validate("entity-dependencies.ndjson", (context, value) =>
					context.dependency(value),
				);
				yield* validate(
					"relationships.ndjson",
					(context, value, endpoints) => context.relationship(value, endpoints),
					(value) => [value.sourceEntityId, value.targetEntityId],
				);
				yield* validate(
					"events.ndjson",
					(context, value, endpoints) => context.event(value, endpoints),
					eventEndpoints,
				);
				yield* forEachRecordPage(runId, "trackers.ndjson", () => Effect.void);
				yield* validate("calendar-source-overrides.ndjson", (context, value) =>
					context.override(value),
				);
				yield* validate("integrations.ndjson", (context, value) => context.integration(value));
				yield* validate("notification-subscriptions.ndjson", (context, value) =>
					context.subscription(value),
				);
				yield* forEachRecordPage(runId, "reminders.ndjson", () => Effect.void);
				yield* forEachRecordPage(runId, "fold-values.ndjson", () => Effect.void);
				return yield* forEachRecordPage(runId, "shared-pages.ndjson", () => Effect.void);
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

			const resolveReferenceMappings = Effect.fnUntraced(function* (
				runId: BackupRunId,
				references: ReadonlyArray<ArchiveReference>,
				assetLocators: ReadonlyMap<string, AssetLocator>,
			) {
				const ids = (namespace: ArchiveReference["targetNamespace"]) => [
					...new Set(
						references.flatMap(({ targetId, targetNamespace }) =>
							targetNamespace === namespace ? [targetId] : [],
						),
					),
				];
				const entityIdMap = new Map(
					(yield* staging.resolveMappings(runId, "entity", ids("entity")))
						.entries()
						.map(([id, destination]) => [id, EntityId.make(destination)] as const),
				);
				const relationshipIdMap = yield* staging.resolveMappings(
					runId,
					"relationship",
					ids("relationship"),
				);
				const eventIdMap = yield* staging.resolveMappings(runId, "event", ids("event"));
				const reminderIds = yield* staging.resolveMappings(runId, "reminder", ids("reminder"));
				const rewriteProperties = Effect.fnUntraced(function* (
					properties: Record<string, unknown>,
					schema: PropertySchema<unknown>,
				) {
					const rewritten = yield* rewritePropertyReferences(
						yield* decodeArchiveJsonObject(properties).pipe(Effect.orDie),
						schema,
						entityIdMap,
						relationshipIdMap,
						(id) => eventIdMap.get(id),
					);
					return yield* rewriteManagedAssetLocators(rewritten, schema, assetLocators);
				});
				return {
					eventIdMap,
					entityIdMap,
					reminderIds,
					relationshipIdMap,
					rewriteProperties: (
						properties: Record<string, unknown>,
						schema: PropertySchema<unknown>,
					) => rewriteProperties(properties, schema).pipe(Effect.mapError(archiveReferenceError)),
				};
			});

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

			const allocateArchiveMappings = Effect.fn("BackupRestoreWriter.allocateArchiveMappings")(
				function* (
					userId: UserId,
					runId: BackupRunId,
					pluginIdByKey: ReadonlyMap<string, string>,
					systemIds: ReadonlySet<string>,
				) {
					yield* staging.assertBootstrapArchiveUnambiguous(userId, runId, pluginIdByKey);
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
										for (const { id } of rows) {
											mappings.push({
												id,
												destinationId: sha256Hex(identityTupleKey("backup-event", userId, id)),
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
									case "shared-pages.ndjson":
									case "integrations.ndjson":
										break;
									case "reminders.ndjson":
									case "relationships.ndjson": {
										for (const { id } of rows) {
											mappings.push({ id, destinationId: yield* newUuid });
										}
										break;
									}
									case "fold-values.ndjson":
									case "calendar-source-overrides.ndjson":
									case "notification-subscriptions.ndjson": {
										for (const { id } of rows) {
											mappings.push({ id, destinationId: id });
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
				privatePlugins: ReadonlyArray<StoredPlugin>,
				systemPlugins: ReadonlyArray<StoredPlugin>,
				manifests: ReadonlyMap<string, PluginManifest>,
				references: ReturnType<typeof archiveReferences>,
			) {
				const release = yield* ServerRelease;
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
				const { rewriteProperties } = yield* resolveReferenceMappings(
					runId,
					metadata.installations.flatMap(references.installation),
					assetLocators,
				);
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
					const manifest = manifests.get(state.packageKey);
					if (!pluginId || !manifest || installationIdByKey.has(state.packageKey)) {
						return yield* archiveError(
							"invalid_entry",
							"Backup plugin installation mapping is invalid",
						);
					}
					const config = yield* rewriteProperties(state.config, manifest.configSchema);
					const userSettingsSchema = manifest.userSettingsSchema;
					const rewrittenUserSettings = yield* rewriteProperties(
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
								manifest.configSchema,
								state.configuredSecretPaths,
								state.lifecycleIntent === "needs-configuration" ||
									state.lifecycleIntent === "incompatible",
							)).needsConfiguration;
					const lifecycle = resolveRestoredInstallationLifecycle(
						state,
						manifest.configSchema,
						redactedConfigNeedsConfiguration,
						isSystemPackage
							? null
							: restoredPrivateIncompatibility(
									metadata.privatePlugins.some(
										(plugin) =>
											plugin.key === state.packageKey && systemPackageIds.has(plugin.packageId),
									),
									manifest,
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
				for (const [index, application] of [
					metadata.profile.application,
					...(metadata.profile.additionalApps ?? []),
				].entries()) {
					if (!application) {
						continue;
					}

					const optionIds = yield* staging.resolveMappings(
						runId,
						"entity",
						application.home.map(({ optionId }) => optionId),
					);
					const keys = [
						...application.pagePreferences.map((item) => item.key),
						...(application.selection ?? []),
					];
					const mappedLists = yield* staging.resolveMappings(
						runId,
						"entity",
						keys.filter((key) => key.startsWith("c:")).map((key) => key.slice(2)),
					);
					const placementInstallations = new Map(installationIdByKey);
					const remapDestination = Effect.fnUntraced(function* (key: string) {
						const prefix = key.slice(0, 2);
						let mapping = placementInstallations;
						if (prefix === "c:") {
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
					yield* applications.save({
						userId,
						revision: 1,
						author: "owner",
						isDefault: index === 0,
						change: { kind: "created" },
						home: yield* remap(application.home),
						origin: index === 0 ? null : (application.origin ?? null),
						pinnedActions: yield* Effect.forEach(application.pinnedActions, remapDestination),
						id:
							index === 0
								? userId
								: "app-" + sha256Base64Url(stableStringify([userId, runId, index])),
						selection: application.selection
							? yield* Effect.forEach(application.selection, remapDestination)
							: null,
						settings: application.settings
							? { ...application.settings, readOnly: index !== 0 && application.settings.readOnly }
							: null,
						pagePreferences: yield* Effect.forEach(application.pagePreferences, (item) =>
							Effect.map(remapDestination(item.key), (key) => ({ ...item, key })),
						),
						presentation: {
							forms: yield* Effect.forEach(application.presentation.forms, (form) =>
								Effect.map(remapDestination(form.key), (key) => ({ ...form, key })),
							),
						},
					});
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
				const systemPlugins = yield* plugins.listActiveSystemPlugins();
				yield* allocateArchiveMappings(
					userId,
					runId,
					pluginIdByKey,
					new Set<string>(systemPlugins.map(({ id }) => id)),
				);
				const privatePlugins = yield* plugins.listPrivateForUser(userId);
				const installed = new Map(
					[...systemPlugins, ...privatePlugins].map(({ id, manifest }) => [id, manifest]),
				);
				const manifests = new Map<string, PluginManifest>();
				for (const [key, id] of pluginIdByKey) {
					const manifest = installed.get(id);
					if (manifest) {
						manifests.set(key, manifest);
					}
				}
				const schemas = archiveSchemas(definitions, pluginIdByKey);
				const references = archiveReferences(schemas, manifests);
				const restoredMetadata = yield* restoreMetadata(
					userId,
					runId,
					metadata,
					assetLocators,
					pluginIdByKey,
					privatePlugins,
					systemPlugins,
					manifests,
					references,
				);
				yield* restoreDefaultSubscriptions(
					userId,
					definitions,
					pluginIdByKey,
					restoredMetadata.privateKeys,
				);
				yield* forEachRecordPage(
					runId,
					"entities.ndjson",
					Effect.fnUntraced(function* (rows) {
						const { rewriteProperties } = yield* resolveReferenceMappings(
							runId,
							rows.flatMap(({ value }) => references.entity(value)),
							assetLocators,
						);
						const entityRows: Array<InsertEntityInput & { readonly id: EntityId }> = [];
						for (const { inserted, value: entity, destinationId } of rows) {
							const id = destinationId === null ? null : EntityId.make(destinationId);
							if (!id) {
								return yield* archiveError("invalid_entry", "Backup entity mapping is incomplete");
							}
							if (!inserted) {
								continue;
							}
							const schema = schemas.entity(entity);
							if (!schema) {
								return yield* archiveError(
									"invalid_entry",
									"Backup references an unavailable entity schema",
								);
							}
							const provider = yield* resolveProvider(pluginIdByKey, entity.provider);
							const properties = yield* rewriteProperties(
								entity.properties,
								schema.propertiesSchema,
							);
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
						return yield* Effect.void;
					}),
				);
				yield* forEachRecordPage(
					runId,
					"entity-dependencies.ndjson",
					Effect.fnUntraced(function* (rows) {
						const { rewriteProperties } = yield* resolveReferenceMappings(
							runId,
							rows.flatMap(({ value }) => references.dependency(value)),
							assetLocators,
						);
						const translationRows: Array<typeof entityTranslation.$inferInsert> = [];
						for (const { inserted, destinationId, value: dependency } of rows) {
							const schema = schemas.entity(dependency);
							if (!schema || destinationId === null) {
								return yield* archiveError(
									"invalid_entry",
									"Backup dependency mapping is incomplete",
								);
							}
							if (inserted && dependency.kind === "snapshot") {
								const id = EntityId.make(destinationId);
								const properties = yield* rewriteProperties(
									dependency.properties,
									schema.propertiesSchema,
								);
								yield* validateProperties(properties, schema.propertiesSchema, "Entity properties");
								yield* assetReferences
									.lock([
										{ properties, ownerUserId: null, propertiesSchema: schema.propertiesSchema },
									])
									.pipe(Effect.catchTag("ManagedAssetReferenceRejected", assetForbidden));
								const provider = yield* resolveProvider(pluginIdByKey, dependency.provider);
								const { contentGeneration } = yield* entities.replaceGlobalEntity({
									id,
									properties,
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
								for (const translation of dependency.translations) {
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
										entityId: id,
										name: translation.name,
										language: translation.language,
										properties: translationProperties,
										sourceContentGeneration: contentGeneration,
										createdAt: parseDate(translation.createdAt),
										updatedAt: parseDate(translation.updatedAt),
										populatedAt: translation.populatedAt
											? parseDate(translation.populatedAt)
											: null,
									});
								}
							}
						}
						yield* translations.insertMany(translationRows);
						return yield* Effect.void;
					}),
				);
				yield* forEachRecordPage(
					runId,
					"relationships.ndjson",
					Effect.fnUntraced(function* (rows) {
						const { entityIdMap, rewriteProperties } = yield* resolveReferenceMappings(
							runId,
							rows.flatMap(({ value }) => references.relationship(value)),
							assetLocators,
						);
						const relationshipRows: Array<Parameters<typeof relationships.insertMany>[0][number]> =
							[];
						for (const { destinationId, value: relationship } of rows) {
							const schema = schemas.relationship(relationship);
							if (
								!schema ||
								relationship.scope !== "user" ||
								(relationship.key !== undefined) !== (schema.keyed === true)
							) {
								return yield* archiveError(
									"invalid_entry",
									"Backup relationship mapping is invalid",
								);
							}
							const rewritten = yield* rewriteRelationshipReferences(relationship, entityIdMap);
							const properties = yield* rewriteProperties(
								relationship.properties,
								schema.propertiesSchema,
							);
							yield* validateProperties(
								properties,
								schema.propertiesSchema,
								"Relationship properties",
							);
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
									destinationId ??
										(yield* archiveError(
											"invalid_entry",
											"Backup relationship mapping is incomplete",
										)),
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
						return yield* Effect.void;
					}),
				);
				yield* forEachRecordPage(
					runId,
					"events.ndjson",
					Effect.fnUntraced(function* (rows) {
						const endpoints = yield* readEndpoints(
							runId,
							rows.map(({ value }) => value.entityId),
						);
						const { eventIdMap, entityIdMap, relationshipIdMap } = yield* resolveReferenceMappings(
							runId,
							rows.flatMap(({ value }) => references.event(value, endpoints.get(value.entityId))),
							assetLocators,
						);
						const eventBatch: Parameters<typeof restoreEventBatch>[0][number][] = [];
						for (const { value: event } of rows) {
							const entityId = entityIdMap.get(event.entityId);
							if (!entityId) {
								return yield* archiveError(
									"invalid_entry",
									"Backup event references an unknown entity",
								);
							}
							const endpoint = endpoints.get(event.entityId);
							if (!endpoint) {
								return yield* archiveError(
									"invalid_entry",
									"Backup event references an unknown entity schema",
								);
							}
							const propertiesSchema = schemas.entity({
								...endpoint,
								entitySchemaPluginKey: event.eventSchemaPluginKey,
							})?.eventSchemas[event.eventSchemaSlug]?.propertiesSchema;
							if (!propertiesSchema) {
								return yield* archiveError(
									"invalid_entry",
									"Backup references an unavailable event schema",
								);
							}
							const rewritten = yield* rewriteEventReferences(
								event,
								propertiesSchema,
								entityIdMap,
								relationshipIdMap,
								(id) => eventIdMap.get(id),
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
						return yield* Effect.void;
					}),
				);
				yield* forEachRecordPage(
					runId,
					"trackers.ndjson",
					Effect.fnUntraced(function* (rows) {
						const trackerDefinitions = [...(yield* applications.list(userId))];
						for (const { value } of rows) {
							if (value.revision < 1) {
								return yield* invalidTrackerRecord();
							}
							if (value.kind === "definition") {
								const { kind: _kind, ...definition } = value;
								if (
									!validDesign(
										{ retired: false, design: definition, expectedRevision: 0 },
										trackerDefinitions,
									)
								) {
									return yield* invalidTrackerRecord();
								}
								yield* applications.define(userId, definition);
								trackerDefinitions.push(definition);
							} else if (value.kind === "item") {
								const { kind: _kind, ...item } = value;
								if (
									!trackerDefinitions.some((d) => d.itemTypeId === item.itemTypeId) ||
									(yield* applications.item(userId, item.id))
								) {
									return yield* invalidTrackerRecord();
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
									return yield* invalidTrackerRecord();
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
									return yield* invalidTrackerRecord();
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
										return yield* invalidTrackerRecord();
									}
									const data = Buffer.alloc(blob.size);
									let offset = 0;
									yield* Stream.runForEach(blob.stream, (chunk) =>
										Effect.gen(function* () {
											if (offset + chunk.length > data.length) {
												return yield* invalidTrackerRecord();
											}
											data.set(chunk, offset);
											offset += chunk.length;
											return yield* Effect.void;
										}),
									);
									if (offset !== data.length || sha256Hex(data) !== hash) {
										return yield* invalidTrackerRecord();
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
										return yield* invalidTrackerRecord();
									}
								}
							}
						}
						return yield* Effect.void;
					}),
				);
				yield* forEachRecordPage(
					runId,
					"calendar-source-overrides.ndjson",
					Effect.fnUntraced(function* (rows) {
						for (const { value: override } of rows) {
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
						return yield* Effect.void;
					}),
				);
				yield* forEachRecordPage(
					runId,
					"integrations.ndjson",
					Effect.fnUntraced(function* (rows) {
						const { rewriteProperties } = yield* resolveReferenceMappings(
							runId,
							rows.flatMap(({ value }) => references.integration(value)),
							assetLocators,
						);
						for (const { value: integration } of rows) {
							const plugin =
								integration.packageKey === null ? undefined : manifests.get(integration.packageKey);
							const settingsSchema = resolveIntegrationSettingsSchema(
								integration,
								plugin?.integrationProviders,
							);
							const pluginInstallationId =
								integration.packageKey === null
									? null
									: restoredMetadata.installationIdByKey.get(integration.packageKey);
							if (
								!settingsSchema ||
								pluginInstallationId === undefined ||
								(integration.packageKey !== null && !plugin)
							) {
								return yield* archiveError(
									"invalid_entry",
									"Backup integration mapping is invalid",
								);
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
									excludedSites: integration.excludedSites,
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
						return yield* Effect.void;
					}),
				);
				yield* forEachRecordPage(
					runId,
					"notification-subscriptions.ndjson",
					Effect.fnUntraced(function* (rows) {
						const { rewriteProperties } = yield* resolveReferenceMappings(
							runId,
							rows.flatMap(({ value }) => references.subscription(value)),
							assetLocators,
						);
						for (const { value: subscription } of rows) {
							const pluginId =
								subscription.signalSchemaPluginKey === null
									? null
									: pluginIdByKey.get(subscription.signalSchemaPluginKey);
							if (pluginId === undefined) {
								return yield* archiveError(
									"invalid_entry",
									"Backup subscription mapping is invalid",
								);
							}
							const definition = schemas.signal(subscription);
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
					}),
				);
				yield* forEachRecordPage(
					runId,
					"reminders.ndjson",
					Effect.fnUntraced(function* (rows) {
						const { entityIdMap, reminderIds } = yield* resolveReferenceMappings(
							runId,
							rows.flatMap(({ value }) => references.reminder(value)),
							assetLocators,
						);
						yield* admission.currentAccount(userId);
						const reminderRows: Array<typeof reminder.$inferInsert> = [];
						for (const { value: row, destinationId } of rows) {
							const unfinished = row.state === "scheduled" || row.state === "processing";
							const entityId = row.entityId === null ? null : entityIdMap.get(row.entityId);
							const parentEntityId =
								row.parentEntityId === null ? null : entityIdMap.get(row.parentEntityId);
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
									row.replacementId === null ? null : reminderIds.get(row.replacementId),
								id:
									destinationId ??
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
						return yield* Effect.void;
					}),
				);
				yield* forEachRecordPage(
					runId,
					"fold-values.ndjson",
					Effect.fnUntraced(function* (rows) {
						yield* restoreFoldValues(
							userId,
							runId,
							rows.map(({ value }) => value),
							pluginIdByKey,
						);
					}),
				);
				yield* forEachRecordPage(
					runId,
					"shared-pages.ndjson",
					Effect.fnUntraced(function* (rows) {
						for (const {
							value: { draft, plugins: named },
						} of rows) {
							const draftMappings = new Map(
								yield* staging.resolveMappings(runId, "entity", [...draftReferences(draft)]),
							);
							for (const [archived, key] of Object.entries(named)) {
								const pluginId = pluginIdByKey.get(key);
								if (pluginId !== undefined) {
									draftMappings.set(archived, pluginId);
								}
							}
							yield* publishing.create(
								userId,
								yield* newUuid,
								yield* remapDraft(draft, draftMappings, (photo) => {
									const restored = assetLocators.get(managedAssetLocatorKey(photo));
									return restored && restored.type !== "remote" ? restored : null;
								}),
							);
						}
					}),
				);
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
					restoredMetadata.installationIdByKey,
					restoredMetadata.activations,
				);
				return yield* Effect.void;
			});

			return { stageArchive, restoreArchive, preflightArchive, assertRequiredPlugins };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(ApplicationsRepository.layer),
	);
}
