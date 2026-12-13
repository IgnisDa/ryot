import { FollowUp } from "@ryot-io/contract/modules/applications/history";
import { AppSettings } from "@ryot-io/contract/modules/applications/profiles";
import { QuestionLibrary } from "@ryot-io/contract/modules/applications/questions";
import { RuleRecord } from "@ryot-io/contract/modules/applications/rules";
import {
	ApplicationPagePreferences,
	ApplicationSelection,
	ApplicationShortcuts,
	DestinationKeys,
	Presentation,
} from "@ryot-io/contract/modules/applications/schemas";
import { TemplateOrigin } from "@ryot-io/contract/modules/applications/templates";
import {
	PhotoUpload,
	TrackerAnswers,
	TrackerDefinition,
	TrackerEntry,
	TrackerField,
	TrackerItem,
} from "@ryot-io/contract/modules/applications/trackers";
import {
	type DataEntityRecord,
	DataRecordProperties,
	DataRecordTimestamp,
} from "@ryot-io/contract/modules/data-records/records";
import { ProviderLibraryMembership } from "@ryot-io/contract/modules/entity-providers/schemas";
import { Filter } from "@ryot-io/contract/modules/filters/schemas";
import { dataJsonSource } from "@ryot-io/contract/modules/imports/data-json";
import { NotificationOutcome } from "@ryot-io/contract/modules/notifications/delivery";
import { ClientPageCompositionIdentity } from "@ryot-io/contract/modules/pages/schemas";
import { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { PluginProviderOperation } from "@ryot-io/contract/modules/plugins/provider-inputs";
import type { DefinitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { PluginInstallationIncompatibilityReason } from "@ryot-io/contract/modules/plugins/schemas";
import {
	CreatePublicationBody,
	PublicationDefinition,
} from "@ryot-io/contract/modules/publications/schemas";
import {
	ReminderReason,
	ReminderScheduleEvidence,
	ReminderState,
} from "@ryot-io/contract/modules/reminders/schemas";
import { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { RyotQLResponse } from "@ryot-io/contract/modules/ryotql/language";
import {
	EntityBrowserPluginRouteAddAction,
	EntityBrowserSavedViewSettings,
	KernelSavedViewRendererName,
	ResultsTableSavedViewSettings,
	SavedViewTableColumn,
} from "@ryot-io/contract/modules/saved-views/schemas";
import { PluginPackageId, PluginPackageSegment } from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { isNamedTimeZone } from "@ryot-io/contract/schema/time-zone";
import { UserPreferences } from "@ryot-io/contract/schema/user-preferences";
import { IsoUtcString, strictStruct } from "@ryot-io/contract/schema/utils";
import { CompiledCatalog } from "@ryot-io/i18n/catalog";
import { MessageKey, MessageValueParam } from "@ryot-io/i18n/message";
import {
	clientArtifactFileFields,
	ClientRuntimeArtifactMetadata,
	PluginClientArtifactFromBase64,
	PluginClientArtifactMetadata,
} from "@ryot-io/plugin-client-contract";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
import { Effect, Schema, type SchemaAST, SchemaIssue } from "effect";

import {
	decodeDataEntityRecord,
	decodeDataEventRecord,
	decodeDataRelationshipRecord,
} from "#modules/data-records/decoder";

import { ArchiveAssistantRecord } from "../assistant";

const nonNegativeInteger = Schema.Finite.pipe(
	Schema.check(Schema.isInt()),
	Schema.check(Schema.isGreaterThanOrEqualTo(0)),
);
const sha256 = Schema.String.pipe(
	Schema.check(Schema.makeFilter((value) => /^[a-f0-9]{64}$/.test(value))),
);
export const decodeArchiveJsonObject = Schema.decodeUnknownEffect(DataRecordProperties);

export const ARCHIVE_SECTION_PATHS = [
	"profile.json",
	"private-plugins.ndjson",
	"installations.ndjson",
	"entities.ndjson",
	"entity-dependencies.ndjson",
	"relationships.ndjson",
	"events.ndjson",
	"trackers.ndjson",
	"plugin-workspaces.ndjson",
	"saved-views.ndjson",
	"calendar-source-overrides.ndjson",
	"integrations.ndjson",
	"notification-subscriptions.ndjson",
	"reminders.ndjson",
	"publications.ndjson",
	"fold-values.ndjson",
	"assistant.ndjson",
] as const;

export type ArchiveSectionPath = (typeof ARCHIVE_SECTION_PATHS)[number];

const ArchiveSectionManifest = strictStruct({
	sha256,
	count: nonNegativeInteger,
	path: Schema.Literals(ARCHIVE_SECTION_PATHS),
});
export type ArchiveSectionManifest = typeof ArchiveSectionManifest.Type;

const ArchiveAssetManifest = strictStruct({
	sha256,
	size: nonNegativeInteger,
	contentType: Schema.String,
	path: Schema.String.pipe(
		Schema.check(Schema.makeFilter((value) => /^assets\/[a-f0-9]{64}$/.test(value))),
	),
});
export type ArchiveAssetManifest = typeof ArchiveAssetManifest.Type;

const ArchiveBlobManifest = strictStruct({
	sha256,
	size: nonNegativeInteger,
	contentType: Schema.String,
	path: Schema.String.pipe(
		Schema.check(Schema.makeFilter((value) => /^blobs\/[a-f0-9]{64}$/.test(value))),
	),
});
export type ArchiveBlobManifest = typeof ArchiveBlobManifest.Type;

const ArchiveClientArtifactFiles = Schema.Array(
	strictStruct({ sha256, size: nonNegativeInteger, ...clientArtifactFileFields }),
);

const ArchiveClientArtifact = Schema.Union([
	strictStruct({ ...ClientRuntimeArtifactMetadata.fields, files: ArchiveClientArtifactFiles }),
	strictStruct({ ...PluginClientArtifactMetadata.fields, files: ArchiveClientArtifactFiles }),
]);
export type ArchiveClientArtifact = typeof ArchiveClientArtifact.Type;

const ArchivePublicationComposition = strictStruct({
	identity: ClientPageCompositionIdentity,
	artifacts: Schema.Array(ArchiveClientArtifact),
	runtimeEntries: Schema.Record(Schema.String, Schema.String),
});

type ArchivePublicationComposition = typeof ArchivePublicationComposition.Type;

export const ArchivePluginDraft = strictStruct({
	packageKey: Schema.String,
	origin: Schema.Literals(["user", "assistant"]),
	files: Schema.Union([
		Schema.Literal("active-source"),
		Schema.Array(strictStruct({ sha256, path: Schema.String, size: nonNegativeInteger })),
	]),
});
export type ArchivePluginDraft = typeof ArchivePluginDraft.Type;

const ArchivePluginDefinitionContract = strictStruct({
	client: PluginManifest.fields.client,
	providers: PluginManifest.fields.providers,
	savedViews: PluginManifest.fields.savedViews,
	entitySchemas: PluginManifest.fields.entitySchemas,
	signalSchemas: PluginManifest.fields.signalSchemas,
	userSettingsSchema: PluginManifest.fields.userSettingsSchema,
	relationshipSchemas: PluginManifest.fields.relationshipSchemas,
	integrationProviders: PluginManifest.fields.integrationProviders,
});
type ArchivePluginDefinitionContract = typeof ArchivePluginDefinitionContract.Type;

export const archivePluginDefinitionContract = (
	manifest: PluginManifest,
): ArchivePluginDefinitionContract => ({
	...(manifest.client === undefined ? {} : { client: manifest.client }),
	providers: manifest.providers,
	savedViews: manifest.savedViews,
	entitySchemas: manifest.entitySchemas,
	signalSchemas: manifest.signalSchemas,
	...(manifest.userSettingsSchema === undefined
		? {}
		: { userSettingsSchema: manifest.userSettingsSchema }),
	relationshipSchemas: manifest.relationshipSchemas,
	integrationProviders: manifest.integrationProviders,
});

export const ArchiveRequiredPlugin = strictStruct({
	contentHash: sha256,
	version: Schema.String,
	packageId: PluginPackageId,
	definitionContract: ArchivePluginDefinitionContract,
});
export type ArchiveRequiredPlugin = typeof ArchiveRequiredPlugin.Type;

export const ArchiveManifest = strictStruct({
	archiveId: Schema.String,
	appVersion: Schema.String,
	version: Schema.Literal(1),
	createdAt: DataRecordTimestamp,
	format: Schema.Literal("ryot-backup"),
	redactions: Schema.Array(Schema.String),
	blobs: Schema.Array(ArchiveBlobManifest),
	assets: Schema.Array(ArchiveAssetManifest),
	sections: Schema.Array(ArchiveSectionManifest),
	requiredPlugins: Schema.Array(ArchiveRequiredPlugin),
});
export type ArchiveManifest = typeof ArchiveManifest.Type;

const ArchiveApplication = strictStruct({
	home: ApplicationShortcuts,
	presentation: Presentation,
	pinnedActions: DestinationKeys,
	selection: ApplicationSelection,
	previousPinnedActions: DestinationKeys,
	previousSelection: ApplicationSelection,
	settings: Schema.optionalKey(AppSettings),
	origin: Schema.optionalKey(TemplateOrigin),
	pagePreferences: ApplicationPagePreferences,
	previousPresentation: Schema.NullOr(Presentation),
	previousHome: Schema.NullOr(ApplicationShortcuts),
});
export const ArchiveProfile = strictStruct({
	name: Schema.String,
	preferences: UserPreferences,
	image: Schema.NullOr(Schema.String),
	rules: Schema.optionalKey(Schema.Array(RuleRecord)),
	application: Schema.optionalKey(ArchiveApplication),
	pluginPublisher: Schema.NullOr(PluginPackageSegment),
	additionalApps: Schema.optionalKey(Schema.Array(ArchiveApplication)),
	questions: Schema.optionalKey(QuestionLibrary.fields.saved.check(Schema.isMaxLength(100))),
});
export type ArchiveProfile = typeof ArchiveProfile.Type;

const ArchivePluginCompiledScript = strictStruct({
	entry: Schema.String,
	javascript: Schema.String,
	operation: Schema.optionalKey(PluginProviderOperation),
});
type ArchivePluginCompiledScript = typeof ArchivePluginCompiledScript.Type;

export const ArchivePrivatePluginRecord = strictStruct({
	key: Schema.String,
	contentHash: sha256,
	version: Schema.String,
	manifest: Schema.Unknown,
	packageId: PluginPackageId,
	catalogs: Schema.Record(Schema.String, CompiledCatalog),
	compiledScripts: Schema.Array(ArchivePluginCompiledScript),
	compiledClient: Schema.optional(PluginClientArtifactFromBase64),
	source: Schema.Record(Schema.String, Schema.Uint8ArrayFromBase64),
});
export type ArchivePrivatePluginRecord = typeof ArchivePrivatePluginRecord.Type;

/**
 * A private plugin as a backup stores it, with its manifest as the plugin's revision recorded it
 * (the form the content hash covers), and that manifest decoded once through the plugin's own
 * upgrade step.
 */
export type ArchivePrivatePlugin = Omit<ArchivePrivatePluginRecord, "manifest"> & {
	readonly manifest: PluginManifest;
	readonly recordedManifest: unknown;
};

export const recordedPrivatePlugin = (
	plugin: ArchivePrivatePlugin,
): ArchivePrivatePluginRecord => ({
	key: plugin.key,
	source: plugin.source,
	version: plugin.version,
	catalogs: plugin.catalogs,
	packageId: plugin.packageId,
	contentHash: plugin.contentHash,
	manifest: plugin.recordedManifest,
	compiledScripts: plugin.compiledScripts,
	...(plugin.compiledClient ? { compiledClient: plugin.compiledClient } : {}),
});

const ArchiveSavedViewReference = Schema.Union([
	strictStruct({ savedViewId: Schema.String, kind: Schema.Literal("custom") }),
	strictStruct({ slug: Schema.String, kind: Schema.Literal("kernel") }),
	strictStruct({ slug: Schema.String, pluginKey: Schema.String, kind: Schema.Literal("plugin") }),
]);
export type ArchiveSavedViewReference = typeof ArchiveSavedViewReference.Type;

const ArchiveInstallation = strictStruct({
	sortOrder: Schema.Finite,
	packageKey: Schema.String,
	config: DataRecordProperties,
	hiddenIntent: Schema.Boolean,
	isInitialized: Schema.Boolean,
	createdAt: DataRecordTimestamp,
	updatedAt: DataRecordTimestamp,
	userSettings: DataRecordProperties,
	healthReason: Schema.NullOr(Schema.String),
	configuredSecretPaths: Schema.Array(Schema.String),
	homeSavedView: Schema.NullOr(ArchiveSavedViewReference),
	incompatibilityReason: Schema.NullOr(PluginInstallationIncompatibilityReason),
	lifecycleIntent: Schema.Literals(["ready", "needs-configuration", "hidden", "incompatible"]),
});
export type ArchiveInstallation = typeof ArchiveInstallation.Type;

type ArchiveRow = Record<string, unknown>;

const archiveOwner = (pluginKey: unknown) =>
	pluginKey === null ? { kind: "kernel" } : { kind: "plugin", pluginId: pluginKey };

const archivePluginKey = (owner: DefinitionOwner): null | string =>
	owner.kind === "plugin" ? owner.pluginId : null;

/**
 * An archive row decoded as the shared data record it maps to, then mapped back to its archived
 * shape. A row naming a field only the record has is refused rather than overwritten. The mapped
 * rows' property order is the archived byte order, so blank lines keep it from being sorted.
 */
const archiveRecordRow = <R, A>(
	decodeRecord: (
		input: unknown,
		options?: SchemaAST.ParseOptions,
	) => Effect.Effect<R, SchemaIssue.Issue>,
	recordKeys: ReadonlyArray<string>,
	toRecord: (row: ArchiveRow) => unknown,
	fromRecord: (record: R) => A | undefined,
) =>
	Schema.declareConstructor<A>()([], () => (row, ast, options) => {
		if (!isObjectRecord(row) || recordKeys.some((key) => Object.hasOwn(row, key))) {
			return Effect.fail(new SchemaIssue.InvalidType(ast, row, options));
		}
		return Effect.flatMap(decodeRecord(toRecord(row), options), (record) => {
			const value = fromRecord(record);
			return value === undefined
				? Effect.fail(new SchemaIssue.InvalidType(ast, row, options))
				: Effect.succeed(value);
		});
	});

const entitySchemaReference = (slug: unknown, pluginKey: unknown) => ({
	slug,
	owner: archiveOwner(pluginKey),
});

export const ArchiveUserEntity = archiveRecordRow(
	decodeDataEntityRecord,
	["key", "kind", "restore", "entitySchema"],
	({
		id,
		provider,
		createdAt,
		updatedAt,
		externalId,
		populatedAt,
		entitySchemaSlug,
		entitySchemaPluginKey,
		...fields
	}) => ({
		...fields,
		key: id,
		kind: "custom",
		restore: { provider, createdAt, updatedAt, externalId, populatedAt },
		entitySchema: entitySchemaReference(entitySchemaSlug, entitySchemaPluginKey),
	}),
	(record) => {
		if (
			record.kind !== "custom" ||
			record.restore === undefined ||
			record.restore.dependency !== undefined
		) {
			return undefined;
		}
		const { restore, entitySchema } = record;
		const entitySchemaSlug: string = entitySchema.slug;
		return {
			id: record.key,
			name: record.name,
			provider: restore.provider,
			createdAt: restore.createdAt,
			updatedAt: restore.updatedAt,

			entitySchemaSlug,
			properties: record.properties,
			externalId: restore.externalId,
			populatedAt: restore.populatedAt,
			entitySchemaPluginKey: archivePluginKey(entitySchema.owner),
		};
	},
);
export type ArchiveUserEntity = typeof ArchiveUserEntity.Type;

const dependencyRow = <E extends null | string, I>(
	record: { readonly name: string } & Pick<DataEntityRecord, "key" | "entitySchema">,
	restore: { readonly externalId: E; readonly provider: ArchiveUserEntity["provider"] },
	dependency: { readonly identity: I },
) => {
	const entitySchemaSlug: string = record.entitySchema.slug;
	return {
		id: record.key,
		name: record.name,
		provider: restore.provider,
		identity: dependency.identity,

		entitySchemaSlug,
		externalId: restore.externalId,
		entitySchemaPluginKey: archivePluginKey(record.entitySchema.owner),
	};
};

export const ArchiveEntityDependency = archiveRecordRow(
	decodeDataEntityRecord,
	["key", "restore", "entitySchema"],
	({
		id,
		kind,
		provider,
		identity,
		externalId,
		entitySchemaSlug,
		entitySchemaPluginKey,
		...fields
	}) => {
		const reference = {
			key: id,
			entitySchema: entitySchemaReference(entitySchemaSlug, entitySchemaPluginKey),
		};
		if (kind !== "snapshot") {
			return {
				...fields,
				...reference,
				kind: "reference",
				restore: { provider, externalId, dependency: { kind, identity } },
			};
		}
		const { createdAt, updatedAt, populatedAt, translations, ...snapshot } = fields;
		return {
			...snapshot,
			...reference,
			kind: "custom",
			restore: {
				provider,
				createdAt,
				updatedAt,
				externalId,
				populatedAt,
				dependency: { kind, identity, translations },
			},
		};
	},
	(record) => {
		if (record.kind === "reference") {
			const { restore } = record;
			const { dependency } = restore;
			return dependency.kind === "provider-reference"
				? { ...dependencyRow(record, restore, dependency), kind: dependency.kind }
				: { ...dependencyRow(record, restore, dependency), kind: dependency.kind };
		}
		if (record.kind !== "custom" || record.restore === undefined) {
			return undefined;
		}
		const { restore } = record;
		const { dependency } = restore;
		if (dependency === undefined) {
			return undefined;
		}
		return {
			...dependencyRow(record, restore, dependency),
			createdAt: restore.createdAt,
			updatedAt: restore.updatedAt,

			kind: dependency.kind,
			properties: record.properties,
			populatedAt: restore.populatedAt,
			translations: dependency.translations,
		};
	},
);
export type ArchiveEntityDependency = typeof ArchiveEntityDependency.Type;
export type ArchiveEntitySnapshot = Extract<ArchiveEntityDependency, { readonly kind: "snapshot" }>;

export const ArchiveRelationship = archiveRecordRow(
	decodeDataRelationshipRecord,
	["restore", "identityKey", "sourceEntityKey", "targetEntityKey", "relationshipSchema"],
	(row) => {
		const {
			id,
			key,
			scope,
			createdAt,
			sourceEntityId,
			targetEntityId,
			relationshipSchemaSlug,
			relationshipSchemaPluginKey,
			...fields
		} = row;
		return {
			...fields,
			key: id,
			sourceEntityKey: sourceEntityId,
			targetEntityKey: targetEntityId,
			relationshipSchema: {
				slug: relationshipSchemaSlug,
				owner: archiveOwner(relationshipSchemaPluginKey),
			},
			...(Object.hasOwn(row, "key") ? { identityKey: key } : {}),
			restore: { scope, createdAt },
		};
	},
	(record) => {
		if (record.restore === undefined) {
			return undefined;
		}
		const { restore, relationshipSchema } = record;
		const relationshipSchemaSlug: string = relationshipSchema.slug;
		return {
			id: record.key,
			sourceEntityId: record.sourceEntityKey,
			targetEntityId: record.targetEntityKey,

			createdAt: restore.createdAt,

			relationshipSchemaSlug,
			...(record.identityKey === undefined ? {} : { key: record.identityKey }),
			scope: restore.scope,
			properties: record.properties,
			relationshipSchemaPluginKey: archivePluginKey(relationshipSchema.owner),
		};
	},
);
export type ArchiveRelationship = typeof ArchiveRelationship.Type;

export const ArchiveEvent = archiveRecordRow(
	decodeDataEventRecord,
	["key", "restore", "entityKey", "sessionEntityKey"],
	({
		id,
		orderKey,
		entityId,
		createdAt,
		updatedAt,
		orderCreatedAt,
		sessionEntityId,
		eventSchemaPluginKey,
		...fields
	}) => ({
		...fields,
		key: id,
		entityKey: entityId,
		...(sessionEntityId === null ? {} : { sessionEntityKey: sessionEntityId ?? null }),
		restore: {
			orderKey,
			createdAt,
			updatedAt,
			orderCreatedAt,
			owner: archiveOwner(eventSchemaPluginKey),
		},
	}),
	(record) => {
		if (record.restore === undefined) {
			return undefined;
		}
		const { restore } = record;
		return {
			id: record.key,
			orderKey: restore.orderKey,
			orderCreatedAt: restore.orderCreatedAt,
			eventSchemaSlug: record.eventSchemaSlug,

			occurredAt: record.occurredAt,
			properties: record.properties,

			entityId: record.entityKey,
			createdAt: restore.createdAt,
			updatedAt: restore.updatedAt,
			sessionEntityId: record.sessionEntityKey ?? null,
			eventSchemaPluginKey: archivePluginKey(restore.owner),
		};
	},
);
export type ArchiveEvent = typeof ArchiveEvent.Type;

export type ArchiveMessageParam = ArchiveMessage | MessageValueParam;

export interface ArchiveMessage {
	readonly key: string;
	readonly pluginKey: null | string;
	readonly params?: { readonly [name: string]: ArchiveMessageParam };
}

const ArchiveMessage = strictStruct({
	key: MessageKey,
	pluginKey: Schema.NullOr(Schema.String),
	params: Schema.optionalKey(
		Schema.Record(
			Schema.String,
			Schema.Union([
				MessageValueParam,
				Schema.suspend((): Schema.Codec<ArchiveMessage> => ArchiveMessage),
			]),
		),
	),
});

const ArchiveDisplayText = Schema.Union([ArchiveMessage, Schema.String]);
export type ArchiveDisplayText = string | ArchiveMessage;

const savedViewFields = {
	id: Schema.String,
	slug: Schema.String,
	icon: Schema.String,
	name: ArchiveDisplayText,
	sortOrder: Schema.Finite,
	isHidden: Schema.Boolean,
	createdAt: DataRecordTimestamp,
	updatedAt: DataRecordTimestamp,
	filter: Schema.optional(Filter),
	sort: Schema.optional(Schema.String),
	pluginKey: Schema.NullOr(Schema.String),
	dataSources: Schema.NullOr(RyotQLDocument),
	settings: Schema.Record(Schema.String, JsonValue),
	arguments: Schema.Record(Schema.String, JsonValue),
	renderer: Schema.Union([
		strictStruct({ kind: Schema.Literal("kernel"), name: KernelSavedViewRendererName }),
		strictStruct({
			pluginKey: Schema.String,
			exportName: Schema.String,
			kind: Schema.Literal("plugin"),
		}),
	]),
};

const ArchiveEntitySchemaReference = strictStruct({
	slug: Schema.String,
	pluginKey: Schema.NullOr(Schema.String),
});
type ArchiveEntitySchemaReference = typeof ArchiveEntitySchemaReference.Type;

const ArchiveSavedViewTableColumn = strictStruct({
	...SavedViewTableColumn.fields,
	label: ArchiveDisplayText,
});

export const ArchiveResultsTableSavedViewSettings = strictStruct({
	...ResultsTableSavedViewSettings.fields,
	columns: Schema.NonEmptyArray(ArchiveSavedViewTableColumn),
});

export const ArchiveEntityBrowserSavedViewSettings = strictStruct({
	...EntityBrowserSavedViewSettings.fields,
	tableColumns: Schema.NullOr(Schema.NonEmptyArray(ArchiveSavedViewTableColumn)),
	subject: strictStruct({
		entityAlias: Schema.NonEmptyString,
		schemas: Schema.NonEmptyArray(ArchiveEntitySchemaReference),
	}),
	addAction: Schema.NullOr(
		Schema.Union([
			strictStruct({
				library: ProviderLibraryMembership,
				schema: ArchiveEntitySchemaReference,
				type: Schema.Literal("provider-search"),
			}),
			EntityBrowserPluginRouteAddAction,
		]),
	),
});

export const ArchiveSavedView = Schema.Union([
	strictStruct({
		...savedViewFields,
		kind: Schema.Literal("custom"),
		isBuiltin: Schema.Literal(false),
	}),
	strictStruct({
		id: Schema.String,
		slug: Schema.String,
		sortOrder: Schema.Finite,
		isHidden: Schema.Boolean,
		isBuiltin: Schema.Literal(true),
		pluginKey: Schema.NullOr(Schema.String),
		kind: Schema.Literal("builtin-override"),
	}),
]);
export type ArchiveSavedView = typeof ArchiveSavedView.Type;

export const ArchiveFoldValue = strictStruct({
	value: JsonValue,
	entityId: Schema.String,
	pluginKey: Schema.String,
});
export type ArchiveFoldValue = typeof ArchiveFoldValue.Type;

export const ArchiveCalendarSourceOverride = strictStruct({
	slug: Schema.String,
	isHidden: Schema.Boolean,
	pluginKey: Schema.String,
});
export type ArchiveCalendarSourceOverride = typeof ArchiveCalendarSourceOverride.Type;

export const ArchiveIntegration = strictStruct({
	id: Schema.String,
	provider: Schema.String,
	isDisabled: Schema.Boolean,
	createdAt: DataRecordTimestamp,
	updatedAt: DataRecordTimestamp,
	minimumProgress: Schema.String,
	maximumProgress: Schema.String,
	sourceKey: Schema.NonEmptyString,
	name: Schema.NullOr(Schema.String),
	providerSpecifics: DataRecordProperties,
	packageKey: Schema.NullOr(Schema.String),
	lot: Schema.Literals(["yank", "sink", "push"]),
	lastFinishedAt: Schema.NullOr(DataRecordTimestamp),
	configuredSecretPaths: Schema.Array(Schema.String),
	extraSettings: strictStruct({ disableOnContinuousErrors: Schema.Boolean }),
}).pipe(
	Schema.check(
		Schema.makeFilter(
			(record) =>
				record.packageKey !== null || (record.provider === dataJsonSource && record.lot === "sink"),
		),
	),
);
export type ArchiveIntegration = typeof ArchiveIntegration.Type;

export const ArchiveNotificationSubscription = strictStruct({
	isActive: Schema.Boolean,
	signalSchemaSlug: Schema.String,
	metadata: Schema.NullOr(JsonValue),
	signalSchemaPluginKey: Schema.NullOr(Schema.String),
});
export type ArchiveNotificationSubscription = typeof ArchiveNotificationSubscription.Type;

export const ArchiveReminder = strictStruct({
	state: ReminderState,
	id: Schema.NonEmptyString,
	entityTitle: Schema.String,
	createdAt: DataRecordTimestamp,
	updatedAt: DataRecordTimestamp,
	reason: Schema.NullOr(ReminderReason),
	entityId: Schema.NullOr(Schema.String),
	timezone: Schema.NullOr(Schema.String),
	dueAt: Schema.NullOr(DataRecordTimestamp),
	replacementId: Schema.NullOr(Schema.String),
	outcome: Schema.NullOr(NotificationOutcome),
	parentEntityId: Schema.NullOr(Schema.String),
	settledAt: Schema.NullOr(DataRecordTimestamp),
	processingAt: Schema.NullOr(DataRecordTimestamp),
	originalSchedule: Schema.NullOr(ReminderScheduleEvidence),
	message: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
}).pipe(
	Schema.check(
		Schema.makeFilter((row) => {
			if (row.timezone !== null && !isNamedTimeZone(row.timezone)) {
				return false;
			}
			if (row.state === "scheduled" || row.state === "processing") {
				if (row.entityId === null || row.dueAt === null || row.timezone === null) {
					return false;
				}
			}
			if (row.state === "processing" && row.processingAt === null) {
				return false;
			}
			if (
				row.state === "needs-scheduling" &&
				(row.dueAt !== null || row.timezone !== null || row.originalSchedule === null)
			) {
				return false;
			}
			return row.state === "settled"
				? row.outcome !== null && row.settledAt !== null
				: row.outcome === null;
		}),
	),
);
export type ArchiveReminder = typeof ArchiveReminder.Type;

export const ArchivePublication = strictStruct({
	document: RyotQLDocument,
	id: Schema.NonEmptyString,
	createdAt: DataRecordTimestamp,
	definition: PublicationDefinition,
	icon: CreatePublicationBody.fields.icon,
	title: CreatePublicationBody.fields.title,
	description: CreatePublicationBody.fields.description,
	showOwnerName: CreatePublicationBody.fields.showOwnerName,
	snapshot: Schema.NullOr(
		strictStruct({
			result: RyotQLResponse,
			composition: ArchivePublicationComposition,
			settings: Schema.Record(Schema.String, JsonValue),
			arguments: Schema.Record(Schema.String, JsonValue),
		}),
	),
});
export type ArchivePublication = typeof ArchivePublication.Type;

export const ArchiveTrackerRecord = Schema.Union([
	strictStruct({
		id: Schema.String,
		revision: Schema.Int,
		title: Schema.String,
		target: Schema.String,
		answers: TrackerAnswers,
		occurredAt: IsoUtcString,
		kind: Schema.Literal("note"),
		scope: Schema.NonEmptyString,
		followUp: Schema.NullOr(FollowUp),
		fields: Schema.Array(TrackerField).check(Schema.isMaxLength(32)),
	}),
	strictStruct({ kind: Schema.Literal("definition"), ...TrackerDefinition.fields }),
	strictStruct({ kind: Schema.Literal("item"), ...TrackerItem.fields }),
	strictStruct({
		kind: Schema.Literal("entry"),
		...TrackerEntry.fields,
		createdAt: IsoUtcString,
		photos: Schema.Array(
			strictStruct({
				original: sha256,
				thumbnail: sha256,
				id: PhotoUpload.fields.id,
				mime: PhotoUpload.fields.mime,
			}),
		).check(Schema.isMaxLength(256)),
	}),
]);
export const ARCHIVE_CODECS = {
	"events.ndjson": ArchiveEvent,
	"profile.json": ArchiveProfile,
	"reminders.ndjson": ArchiveReminder,
	"entities.ndjson": ArchiveUserEntity,
	"fold-values.ndjson": ArchiveFoldValue,
	"saved-views.ndjson": ArchiveSavedView,
	"trackers.ndjson": ArchiveTrackerRecord,
	"publications.ndjson": ArchivePublication,
	"integrations.ndjson": ArchiveIntegration,
	"assistant.ndjson": ArchiveAssistantRecord,
	"installations.ndjson": ArchiveInstallation,
	"relationships.ndjson": ArchiveRelationship,
	"plugin-workspaces.ndjson": ArchivePluginDraft,
	"private-plugins.ndjson": ArchivePrivatePluginRecord,
	"entity-dependencies.ndjson": ArchiveEntityDependency,
	"calendar-source-overrides.ndjson": ArchiveCalendarSourceOverride,
	"notification-subscriptions.ndjson": ArchiveNotificationSubscription,
} as const;

export type ArchiveRecords = {
	readonly profile: ArchiveProfile;
	readonly reminders: ReadonlyArray<ArchiveReminder>;
	readonly entities: ReadonlyArray<ArchiveUserEntity>;
	readonly foldValues: ReadonlyArray<ArchiveFoldValue>;
	readonly savedViews: ReadonlyArray<ArchiveSavedView>;
	readonly publications: ReadonlyArray<ArchivePublication>;
	readonly integrations: ReadonlyArray<ArchiveIntegration>;
	readonly installations: ReadonlyArray<ArchiveInstallation>;
	readonly relationships: ReadonlyArray<ArchiveRelationship>;
	readonly privatePlugins: ReadonlyArray<ArchivePrivatePlugin>;
	readonly entityDependencies: ReadonlyArray<ArchiveEntityDependency>;
	readonly calendarSourceOverrides: ReadonlyArray<ArchiveCalendarSourceOverride>;
	readonly notificationSubscriptions: ReadonlyArray<ArchiveNotificationSubscription>;
};
