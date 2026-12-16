import { unknownToMessage } from "@ryot-io/contract/errors";
import { PolicyRejected } from "@ryot-io/contract/modules/changes/policies";
import {
	CreateEventsResponse,
	type EventCreateFailureReason,
} from "@ryot-io/contract/modules/events/schemas";
import {
	INGESTION_CAPTURE_MAX_BYTES,
	type IngestionReason,
	type IngestionScope,
	IngestionSummary,
} from "@ryot-io/contract/modules/imports/ingestion";
import type { ImportRunFailureReason } from "@ryot-io/contract/modules/imports/schemas";
import type { ImportRunFailureStage } from "@ryot-io/contract/modules/imports/types";
import {
	type DefinitionOwner,
	definitionOwner,
	definitionOwnerPluginId,
} from "@ryot-io/contract/modules/plugins/references";
import {
	EntityId,
	EntitySchemaSlug,
	EventSchemaSlug,
	ImportRunId,
	IntegrationId,
	PluginId,
	RelationshipSchemaSlug,
	SandboxProviderId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { definitionLookup, DefinitionSnapshot } from "@ryot-io/definitions/snapshot";
import {
	genericImportChunkOperationIds,
	genericImportChunkSchema,
	type GenericImportEntityReference,
	genericImportItemIntents,
	type GenericImportWriteItem,
} from "@ryot-io/plugin-backend-sdk/imports";
import { providerResolveResultSchema } from "@ryot-io/plugin-backend-sdk/provider";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
import { Context, Effect, Layer, Option, Ref, Schema, type Scope } from "effect";
import type { WorkflowEngine, WorkflowInstance } from "effect/workflow/WorkflowEngine";

import {
	type Changes,
	type EntityReference,
	eventCreateChange,
	kernelWriter,
} from "#modules/changes/changes";
import { ImportItemCommitted } from "#modules/changes/receipts";
import { ChangeSets, type ImportItemCommit } from "#modules/changes/service";
import { CollectionsService } from "#modules/collections/service";
import { mapReferences, referenceFieldValues } from "#modules/data-records/references";
import { DefinitionRepository } from "#modules/definitions/repository";
import { definitionText } from "#modules/definitions/text";
import { awaitEntityImport } from "#modules/entities/providers/entity-import-job";
import { EntityImportWorkflowOperations } from "#modules/entities/providers/operations-workflow";
import { EntitiesRepository } from "#modules/entities/repository";
import { DomainLifecycleCommand } from "#modules/entities/write-context";
import { IdempotencyKeys } from "#modules/mutations/idempotency";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import {
	samePluginPin,
	sameRevisionPin,
	type ScriptPluginRevision,
} from "#modules/scripts/authorization/principal";
import { DatabaseSession } from "#platform/db/session";
import { forgetWorkflowSteps, inWorkflowStepScope, makeActivity } from "#platform/workflow/scope";

import {
	genericIngestionBatchResult,
	genericIngestionFailureOperation,
	genericIngestionOperations,
	type IngestionOperation,
	operationIssue,
	reconcileGenericIngestionBatch,
} from "./batch-results";
import { IngestionCaptures } from "./capture-service";
import { IntegrationEventWrites } from "./integration-event-writes";
import {
	genericImportOperationCommand,
	genericImportOperationIdentity,
	genericImportRecordCommand,
} from "./outcomes";
import { ImportsRepository, type RunKeyEntity, RunKeyEntry } from "./repository";
import { ImportSourceStateStore } from "./runtime/source-state-store";
import { ImportRunError, toWorkflowError } from "./runtime/workflow-errors";

export const GenericImportChunkPayload = Schema.Struct({
	userId: UserId,
	runId: ImportRunId,
	ordinal: Schema.Finite,
	batchId: Schema.NonEmptyString,
	command: DomainLifecycleCommand,
	captureId: Schema.NonEmptyString,
	artifactOwnerExecutionId: Schema.String,
	inputFingerprint: Schema.NonEmptyString,
	integrationId: Schema.optional(IntegrationId),
}).pipe(
	Schema.check(
		Schema.makeFilter(
			(value) =>
				(value.command.causation.importRunId === value.runId &&
					(value.integrationId === undefined
						? value.command.causation.source === "import" &&
							value.command.causation.integrationId === undefined
						: value.command.causation.source === "integration" &&
							value.command.causation.integrationId === value.integrationId)) ||
				"Generic import command does not match its trusted integration subject",
		),
	),
);

const failureReasonByStage = {
	event_policy: { code: "event-policy-failed" },
	source_fetch: { code: "source-fetch-failed" },
	database_commit: { code: "database-commit-failed" },
	provider_details: { code: "provider-details-failed" },
	provider_resolution: { code: "provider-resolution-failed" },
	input_transformation: { code: "input-transformation-failed" },
} as const satisfies Record<ImportRunFailureStage, ImportRunFailureReason>;

/** A run key an intent declares: an entity's, with its schema, or a relationship's. */
type DeclaredRunKey =
	| { readonly runKey: string; readonly relationship: true; readonly itemIdentity: string }
	| { readonly runKey: string; readonly itemIdentity: string; readonly entitySchemaSlug: string };

type ImportEventOutcomes = {
	readonly scope: IngestionScope;
	readonly inputFingerprint: string;
	readonly runKeys?: ReadonlyArray<DeclaredRunKey>;
	readonly events: ReadonlyArray<undefined | IngestionOperation>;
};

const stageReason = (stage: ImportRunFailureStage): IngestionReason => ({
	key: null,
	code: failureReasonByStage[stage].code,
});

const eventFailureReason = (reason: EventCreateFailureReason): IngestionReason =>
	stageReason(reason.code === "policy-execution-failed" ? "event_policy" : "database_commit");

/** A record its policies refused carries their reason; any other failure, its stage's code. */
const itemFailureReason = (error: unknown): IngestionReason => {
	if (error instanceof PolicyRejected && error.reason.code === "policy-rejected") {
		return error.reason;
	}
	return stageReason(error instanceof GenericImportProviderError ? error.stage : "database_commit");
};

/**
 * Records the outcome and issue of every event create that was skipped by a policy or failed; an event
 * without an operation records nothing.
 */
const recordEventOutcomes = Effect.fn("imports.recordEventOutcomes")(function* (
	target: ImportEventOutcomes,
	events: CreateEventsResponse,
) {
	const repository = yield* ImportsRepository;
	yield* repository.recordTransferredEvents(
		target.scope,
		events.outcomes.flatMap((outcome) => {
			const operation = target.events[outcome.index];
			return operation && outcome.status === "written"
				? [{ eventId: outcome.eventId, operationId: operation.operationId }]
				: [];
		}),
	);
	for (const outcome of events.outcomes) {
		const operation = target.events[outcome.index];
		if (operation === undefined || outcome.status === "written") {
			continue;
		}
		const skipped = outcome.status === "skipped_by_policy";
		const reason: IngestionReason = skipped
			? { message: outcome.reason, code: "policy-rejected" }
			: eventFailureReason(outcome.reason);
		if (!skipped) {
			yield* Effect.logWarning("Import event failed", {
				code: outcome.reason.code,
				operationId: operation.operationId,
			});
		}
		yield* repository.recordOutcome(target.scope, {
			...operation,
			reason,
			inputFingerprint: target.inputFingerprint,
			result: skipped ? "skipped" : "unsuccessful",
		});
		yield* repository.recordIssue(
			target.scope,
			operationIssue(operation, skipped ? "warning" : "error", reason),
		);
	}
});

/**
 * An import item's commit: the transaction that records its result also records the outcomes of the
 * events it did not write and the run keys of the entities it committed, under the run's outcome locks.
 */
const importItemCommit = Effect.fn("imports.importItemCommit")(function* (
	outcomes: ImportEventOutcomes,
) {
	const repository = yield* ImportsRepository;
	return {
		lock: (transaction) =>
			repository
				.lockOutcomes(outcomes.scope, transaction)
				.pipe(Effect.catchTag("DatabaseSessionStateError", Effect.die)),
		recorded: (committed) =>
			Effect.gen(function* () {
				yield* recordEventOutcomes(outcomes, committed.events);
				const entityIds = new Map(
					committed.entities.map(({ entityId, itemIdentity }) => [itemIdentity, entityId]),
				);
				const relationshipIds = new Map(
					committed.relationships.map(({ itemIdentity, relationshipId }) => [
						itemIdentity,
						relationshipId,
					]),
				);
				const runKeys = (outcomes.runKeys ?? []).flatMap(
					(key): ReadonlyArray<typeof RunKeyEntry.Type> => {
						if ("relationship" in key) {
							const relationshipId = relationshipIds.get(key.itemIdentity);
							return relationshipId === undefined || relationshipId === null
								? []
								: [{ relationshipId, runKey: key.runKey, itemIdentity: key.itemIdentity }];
						}
						const entityId = entityIds.get(key.itemIdentity);
						return entityId === undefined ? [] : [{ ...key, entityId }];
					},
				);
				if (runKeys.length > 0) {
					yield* repository.recordRunKeys(outcomes.scope, runKeys);
				}
			}).pipe(
				Effect.catchTags({ SchemaError: Effect.die, DatabaseSessionStateError: Effect.die }),
				Effect.provideService(ImportsRepository, repository),
			),
	} satisfies ImportItemCommit;
});

const GenericImportProvider = Schema.Struct({
	pluginId: PluginId,
	id: SandboxProviderId,
	pluginScope: Schema.Literals(["system", "user"]),
});

class GenericImportProviderError extends Schema.TaggedError<
	GenericImportProviderError,
	{ readonly brand: unique symbol }
>()("GenericImportProviderError", {
	message: Schema.String,
	stage: Schema.Literals(["provider_resolution", "provider_details"]),
}) {}

const resolveGenericImportProvider = (
	intent: GenericImportWriteItem["entities"][number],
	userId: UserId,
	executionId: string,
	owner: DefinitionOwner,
) =>
	makeActivity({
		error: ImportRunError,
		success: GenericImportProvider,
		name: `resolve-generic-import-provider-${executionId}`,
		execute: Effect.gen(function* () {
			const descriptor = intent.providerResolution;
			if (!descriptor) {
				return yield* new ImportRunError({ message: "Provider resolution descriptor is missing" });
			}
			const runtime = yield* PluginRuntimeResolver;
			const provider = yield* runtime.findProviderAvailableToUserByReference(userId, {
				owner,
				slug: descriptor.providerSlug,
			});
			if (!provider) {
				return yield* new ImportRunError({
					message: `Provider '${descriptor.providerSlug}' is unavailable`,
				});
			}
			if (
				owner.kind !== "plugin" ||
				provider.pluginId !== owner.pluginId ||
				provider.rootEntitySchemaSlug !== intent.entitySchemaSlug
			) {
				return yield* new ImportRunError({
					message: `Provider '${descriptor.providerSlug}' does not provide entity schema '${intent.entitySchemaSlug}'`,
				});
			}
			return {
				id: provider.id,
				pluginScope: provider.pluginScope,
				pluginId: PluginId.make(provider.pluginId),
			};
		}).pipe(Effect.mapError(toWorkflowError)),
	});

const resolveProviderEntity = Effect.fn("imports.resolveProviderEntity")(function* (
	intent: GenericImportWriteItem["entities"][number],
	userId: UserId,
	command: DomainLifecycleCommand,
	executionId: string,
	owner: DefinitionOwner,
) {
	const descriptor = intent.providerResolution;
	if (!descriptor) {
		return undefined;
	}
	const provider = yield* resolveGenericImportProvider(intent, userId, executionId, owner).pipe(
		Effect.mapError(
			(error) =>
				new GenericImportProviderError({ message: error.message, stage: "provider_resolution" }),
		),
	);
	const operations = yield* EntityImportWorkflowOperations;
	const resolved = yield* operations
		.processProviderResolve(
			{
				accountUserId: userId,
				providerId: provider.id,
				value: descriptor.value,
				lane: command.causation.lane,
				writeContext: command.writeContext,
				identifierType: descriptor.identifierType,
				userId: provider.pluginScope === "user" ? userId : null,
			},
			`${executionId}-resolve`,
		)
		.pipe(
			Effect.flatMap((result) =>
				result.error
					? Effect.fail(
							new GenericImportProviderError({
								stage: "provider_resolution",
								message: result.error.message,
							}),
						)
					: Schema.decodeUnknownEffect(providerResolveResultSchema)(result.value).pipe(
							Effect.mapError(
								(error) =>
									new GenericImportProviderError({
										stage: "provider_resolution",
										message: `Invalid provider resolution result: ${error.message}`,
									}),
							),
						),
			),
			Effect.mapError((error) =>
				error instanceof GenericImportProviderError
					? error
					: new GenericImportProviderError({
							stage: "provider_resolution",
							message: unknownToMessage(error),
						}),
			),
		);
	if (resolved.externalId === null) {
		return undefined;
	}
	const importCommand =
		(command.writeContext?.pluginRevision ?? null) === null
			? {
					...command,
					writeContext: yield* operations
						.preRegisterProviderImport(
							{
								userId,
								accountUserId: userId,
								providerId: provider.id,
								pluginId: provider.pluginId,
							},
							executionId,
						)
						.pipe(
							Effect.mapError(
								(error) =>
									new GenericImportProviderError({
										message: error.message,
										stage: "provider_details",
									}),
							),
						),
				}
			: command;
	const providerEntity = yield* awaitEntityImport({
		executionId,
		command: importCommand,
		providerId: provider.id,
		pluginId: provider.pluginId,
		externalId: resolved.externalId,
		entitySchemaSlug: EntitySchemaSlug.make(intent.entitySchemaSlug),
		entityScope: { userId, type: provider.pluginScope === "system" ? "global" : "user" },
	}).pipe(
		Effect.mapError(
			(error) =>
				new GenericImportProviderError({ message: error.message, stage: "provider_details" }),
		),
	);
	return providerEntity.id;
});

/** The entities and relationships earlier items of the run committed, by run key. */
type RunKeys = ReadonlyMap<string, RunKeyEntity>;

type GenericImportDefinitions = ReturnType<typeof definitionLookup>;

/**
 * The source a chunk came from: a plugin, pinned to its own definitions and providers, or the
 * kernel, whose items name the owner of the definitions they write, among those the user has.
 */
type GenericImportSource = {
	readonly owner: DefinitionOwner;
	readonly revision: null | ScriptPluginRevision;
};

const sameOwner = (left: DefinitionOwner, right: DefinitionOwner) =>
	definitionOwnerPluginId(left) === definitionOwnerPluginId(right);

/** The owner of the definitions the item names. */
const itemOwner = (item: GenericImportWriteItem, source: GenericImportSource) =>
	source.revision === null ? (item.owner ?? source.owner) : source.owner;

const runKeyEntity = (runKeys: RunKeys, runKey: string) => {
	const committed = runKeys.get(runKey);
	return committed !== undefined && "entityId" in committed ? committed : undefined;
};

const runKeyOf = (reference: undefined | GenericImportEntityReference) =>
	reference === undefined || typeof reference === "string" ? undefined : reference.runKey;

const isRunKeyReference = (value: unknown): value is { readonly runKey: string } =>
	isObjectRecord(value) && typeof value["runKey"] === "string" && Object.keys(value).length === 1;

/** Every `{ runKey }` a value contains at any depth: the run keys an item may need loaded. */
const candidateRunKeys = (value: unknown, keys: Array<string> = []): Array<string> => {
	if (isRunKeyReference(value)) {
		keys.push(value.runKey);
	} else if (Array.isArray(value)) {
		for (const item of value) {
			candidateRunKeys(item, keys);
		}
	} else if (isObjectRecord(value)) {
		for (const item of Object.values(value)) {
			candidateRunKeys(item, keys);
		}
	}
	return keys;
};

/** The run keys the reference fields of a properties schema name as `{ runKey }`. */
const propertyRunKeys = (
	properties: Readonly<Record<string, unknown>>,
	schema: undefined | PropertySchema,
) =>
	schema === undefined
		? []
		: referenceFieldValues(properties, schema).flatMap(({ value }) =>
				isRunKeyReference(value) ? [value.runKey] : [],
			);

const subjectSchemaSlug = (
	item: GenericImportWriteItem,
	event: GenericImportWriteItem["events"][number],
	runKeys: RunKeys,
) => {
	if (event.subjectEntityId !== undefined) {
		return undefined;
	}
	const { entityAlias } = event;
	return typeof entityAlias === "string"
		? item.entities.find(({ alias }) => alias === entityAlias)?.entitySchemaSlug
		: runKeyEntity(runKeys, entityAlias.runKey)?.entitySchemaSlug;
};

/** The properties schema of an intent of the item, when the item names its definition. */
const intentPropertiesSchema = (
	item: GenericImportWriteItem,
	intent: ReturnType<typeof genericImportItemIntents>[number],
	definitions: GenericImportDefinitions,
	owner: DefinitionOwner,
	runKeys: RunKeys,
): undefined | PropertySchema => {
	const entitySchema = (slug: string | undefined) =>
		slug === undefined
			? undefined
			: definitions.getEntitySchema({ owner, slug: EntitySchemaSlug.make(slug) });
	if ("eventSchemaSlug" in intent) {
		return entitySchema(subjectSchemaSlug(item, intent, runKeys))?.eventSchemas[
			intent.eventSchemaSlug
		]?.propertiesSchema;
	}
	if ("relationshipSchemaSlug" in intent) {
		return definitions.getRelationshipSchema({
			owner,
			slug: RelationshipSchemaSlug.make(intent.relationshipSchemaSlug),
		})?.propertiesSchema;
	}
	return "entitySchemaSlug" in intent
		? entitySchema(intent.entitySchemaSlug)?.propertiesSchema
		: undefined;
};

/** The item's intents other than its entities, each with the entities it names. */
const referencingIntents = (item: GenericImportWriteItem) => [
	...item.events.map((event) => ({
		intent: event,
		references: [
			...(event.subjectEntityId === undefined ? [event.entityAlias] : []),
			...(event.sessionEntityAlias === undefined ? [] : [event.sessionEntityAlias]),
		],
	})),
	...item.relationships.map((relationship) => ({
		intent: relationship,
		references: [relationship.sourceAlias, relationship.targetAlias],
	})),
	...(item.collectionMemberships ?? []).map((membership) => ({
		intent: membership,
		references: [membership.entityAlias],
	})),
];

const itemRunKeys = (item: GenericImportWriteItem) =>
	[
		...item.entities.map(({ runKey }) => runKey),
		...item.relationships.map(({ runKey }) => runKey),
		...[
			item.subjectEntityAlias,
			...referencingIntents(item).flatMap(({ references }) => references),
		].map(runKeyOf),
		...genericImportItemIntents(item).flatMap((intent) =>
			"properties" in intent ? candidateRunKeys(intent.properties) : [],
		),
	].flatMap((runKey) => (runKey === undefined ? [] : [runKey]));

/**
 * The item without the intents that name a run key no earlier item of the run committed, in an entity
 * reference or a property, whose operation IDs are `unresolved`; or `refused`, with the item whole,
 * when it declares a run key another item already committed, an entity of it names an uncommitted
 * key, or a plugin source's item names another owner.
 */
const resolveItemRunKeys = (
	item: GenericImportWriteItem,
	runKeys: RunKeys,
	runId: DomainLifecycleCommand["causation"]["importRunId"],
	source: GenericImportSource,
	definitions: GenericImportDefinitions,
) => {
	const refused = { _tag: "refused" as const };
	if (
		source.revision !== null &&
		item.owner !== undefined &&
		!sameOwner(item.owner, source.owner)
	) {
		return refused;
	}
	const declared = new Set<string>();
	for (const { runKey, operationId } of [...item.entities, ...item.relationships]) {
		if (runKey === undefined) {
			continue;
		}
		const committed = runKeys.get(runKey)?.itemIdentity;
		if (
			declared.has(runKey) ||
			(committed !== undefined &&
				committed !== genericImportOperationIdentity(runId, item, operationId))
		) {
			return refused;
		}
		declared.add(runKey);
	}
	const owner = itemOwner(item, source);
	const uncommitted = (intent: ReturnType<typeof genericImportItemIntents>[number]) =>
		"properties" in intent &&
		propertyRunKeys(
			intent.properties,
			intentPropertiesSchema(item, intent, definitions, owner, runKeys),
		).some((runKey) => !runKeys.has(runKey));
	if (item.entities.some(uncommitted)) {
		return refused;
	}
	const unresolved = new Set(
		referencingIntents(item).flatMap(({ intent, references }) =>
			references.some((reference) => {
				const runKey = runKeyOf(reference);
				return runKey !== undefined && runKeyEntity(runKeys, runKey) === undefined;
			}) || uncommitted(intent)
				? [intent.operationId]
				: [],
		),
	);
	const resolves = ({ operationId }: { readonly operationId: string }) =>
		!unresolved.has(operationId);
	return {
		unresolved,
		_tag: "resolved" as const,
		item:
			unresolved.size === 0
				? item
				: {
						...item,
						events: item.events.filter(resolves),
						relationships: item.relationships.filter(resolves),
						...(item.collectionMemberships === undefined
							? {}
							: { collectionMemberships: item.collectionMemberships.filter(resolves) }),
					},
	};
};

const itemOperationIds = (item: GenericImportWriteItem) =>
	genericImportItemIntents(item).map(({ operationId }) => operationId);

/** Whether the item only creates events, none coalesced, about entities earlier items committed. */
const eventOnly = (item: GenericImportWriteItem) =>
	typeof item.subjectEntityAlias !== "string" &&
	item.entities.length === 0 &&
	item.relationships.length === 0 &&
	(item.collectionMemberships ?? []).length === 0 &&
	item.events.every(
		(event) =>
			event.coalescing === undefined &&
			typeof event.sessionEntityAlias !== "string" &&
			(event.subjectEntityId !== undefined || typeof event.entityAlias !== "string"),
	);

/**
 * Whether the event belongs to an event group of its entity's schema. An event about a run-keyed
 * entity uses the schema its key recorded, and one about an entity ID that entity's, from `subjects`.
 */
const groupedEvent = (
	item: GenericImportWriteItem,
	event: GenericImportWriteItem["events"][number],
	definitions: GenericImportDefinitions,
	owner: DefinitionOwner,
	runKeys: RunKeys,
	subjects?: ReadonlyMap<
		EntityId,
		{ readonly entitySchemaSlug: string; readonly entitySchemaPluginId: null | string }
	>,
) => {
	let entitySchemaSlug: string | undefined;
	if (event.subjectEntityId === undefined) {
		const { entityAlias } = event;
		entitySchemaSlug =
			typeof entityAlias === "string"
				? item.entities.find(({ alias }) => alias === entityAlias)?.entitySchemaSlug
				: runKeyEntity(runKeys, entityAlias.runKey)?.entitySchemaSlug;
	} else {
		const subject = subjects?.get(EntityId.make(event.subjectEntityId));
		entitySchemaSlug =
			subject !== undefined && sameOwner(definitionOwner(subject.entitySchemaPluginId), owner)
				? subject.entitySchemaSlug
				: undefined;
	}
	const entitySchema =
		entitySchemaSlug === undefined
			? undefined
			: definitions.getEntitySchema({ owner, slug: EntitySchemaSlug.make(entitySchemaSlug) });
	return Object.values(entitySchema?.eventSchemas ?? {}).some(
		(schema) =>
			schema.eventGroup !== undefined &&
			(schema.slug === event.eventSchemaSlug ||
				schema.eventGroup.dependents.some(
					(dependent) => dependent.eventSchemaSlug === event.eventSchemaSlug,
				)),
	);
};

/**
 * How an item's events commit: an item with an event of a declared event group commits its events
 * all-or-nothing, and needs a subject among its own user-owned entities and no coalesced event; any
 * other item's events are independent creates. The commit checks everything else the item writes.
 */
const genericItemEvents = Effect.fn("imports.genericItemEvents")(function* (
	item: GenericImportWriteItem,
	userId: UserId,
	definitions: GenericImportDefinitions,
	owner: DefinitionOwner,
	runKeys: RunKeys,
) {
	const subjectIds = item.events.flatMap(({ subjectEntityId }) =>
		subjectEntityId === undefined ? [] : [EntityId.make(subjectEntityId)],
	);
	const subjects =
		subjectIds.length === 0
			? undefined
			: yield* (yield* EntitiesRepository).getEntityScopesForUser(subjectIds, userId);
	const grouped = item.events.some((event) =>
		groupedEvent(item, event, definitions, owner, runKeys, subjects),
	);
	if (!grouped) {
		return { independentEvents: true } as const;
	}
	if (item.events.some((event) => event.coalescing !== undefined)) {
		return yield* new ImportRunError({ message: "Event-group imports cannot coalesce events" });
	}
	const subject = item.entities.find((intent) => intent.alias === item.subjectEntityAlias);
	if (!subject || subject.providerResolution || subject.scope === "global") {
		return yield* new ImportRunError({
			message: "An event-group import requires a user-owned subject entity",
		});
	}
	return {};
});

const unknownAlias = (alias: string) =>
	new ImportRunError({ message: `Import intent references an unknown entity alias '${alias}'` });

const unknownRunKey = (runKey: string) =>
	new ImportRunError({ message: `Import intent references an uncommitted run key '${runKey}'` });

/**
 * The item as one change set: its entities by alias, relationships, events other than coalesced ones,
 * and collection memberships. An entity resolved through its provider is referenced, or preferred by
 * its match; any other is created unless its entity ID or match finds one. A run key names the entity
 * an earlier item committed, and a `{ runKey }` in a property's entity or relationship reference field
 * the entity or relationship.
 */
const genericItemChanges = Effect.fnUntraced(function* (
	item: GenericImportWriteItem,
	command: DomainLifecycleCommand,
	resolved: ReadonlyMap<string, EntityId>,
	membershipFields: Readonly<Record<string, unknown>>,
	runKeys: RunKeys,
	definitions: GenericImportDefinitions,
	owner: DefinitionOwner,
) {
	const identity = (operationId: string) =>
		genericImportOperationIdentity(command.causation.importRunId, item, operationId);
	const withRunKeys = (
		properties: Record<string, JsonValue>,
		schema: undefined | PropertySchema,
	) =>
		schema === undefined || propertyRunKeys(properties, schema).length === 0
			? Effect.succeed(properties)
			: mapReferences(properties, schema, ({ kind, value }) => {
					if (!isRunKeyReference(value)) {
						return Effect.succeed(value);
					}
					const committed = runKeys.get(value.runKey);
					let id: string | undefined;
					if (kind === "entity-id" && committed !== undefined && "entityId" in committed) {
						id = committed.entityId;
					} else if (
						kind === "relationship-id" &&
						committed !== undefined &&
						"relationshipId" in committed
					) {
						id = committed.relationshipId;
					}
					return id === undefined ? Effect.fail(unknownRunKey(value.runKey)) : Effect.succeed(id);
				});
	const schemaOf = (intent: ReturnType<typeof genericImportItemIntents>[number]) =>
		intentPropertiesSchema(item, intent, definitions, owner, runKeys);
	const entityProperties = new Map(
		yield* Effect.forEach(item.entities, (intent) =>
			Effect.map(
				withRunKeys(intent.properties, schemaOf(intent)),
				(properties) => [intent.alias, properties] as const,
			),
		),
	);
	const member = (
		reference: GenericImportEntityReference,
	): Effect.Effect<
		{ readonly member: EntityReference; readonly memberSchemaSlug: string },
		ImportRunError
	> => {
		if (typeof reference !== "string") {
			const committed = runKeyEntity(runKeys, reference.runKey);
			return committed === undefined
				? Effect.fail(unknownRunKey(reference.runKey))
				: Effect.succeed({
						memberSchemaSlug: committed.entitySchemaSlug,
						member: { kind: "existing", entityId: committed.entityId },
					});
		}
		const intent = item.entities.find(({ alias }) => alias === reference);
		return intent === undefined
			? Effect.fail(unknownAlias(reference))
			: Effect.succeed({
					memberSchemaSlug: intent.entitySchemaSlug,
					member: { kind: "keyed", key: intent.alias },
				});
	};
	const entity = (reference: GenericImportEntityReference) =>
		Effect.map(member(reference), (value) => value.member);
	const requested = item.collectionMemberships ?? [];
	const memberships =
		requested.length === 0
			? { creates: [], relationships: { events: [], upserts: [] } }
			: yield* (yield* CollectionsService).namedMemberships({
					membershipFields,
					occurredAt: command.occurredAt,
					memberships: yield* Effect.forEach(requested, (membership) =>
						Effect.map(member(membership.entityAlias), (value) => ({
							...value,
							collectionName: membership.collectionName,
							itemIdentity: identity(membership.operationId),
						})),
					),
				});
	const relationships = yield* Effect.forEach(item.relationships, (relationship) =>
		Effect.gen(function* () {
			return {
				mode: relationship.propertiesMode ?? "replace",
				write: {
					source: yield* entity(relationship.sourceAlias),
					target: yield* entity(relationship.targetAlias),
					itemIdentity: identity(relationship.operationId),
					properties: yield* withRunKeys(relationship.properties, schemaOf(relationship)),
					...(relationship.key === undefined ? {} : { key: relationship.key }),
					relationshipSchemaSlug: relationship.relationshipSchemaSlug,
				},
			};
		}),
	);
	return {
		relationships: {
			events: memberships.relationships.events,
			ensures: relationships.flatMap(({ mode, write }) => (mode === "keep" ? [write] : [])),
			upserts: [
				...relationships.flatMap(({ mode, write }) =>
					mode === "keep" ? [] : [{ ...write, propertiesMode: mode }],
				),
				...memberships.relationships.upserts,
			],
		},
		events: {
			changes: yield* Effect.forEach(
				item.events.filter((event) => event.coalescing === undefined),
				(event) =>
					Effect.gen(function* () {
						return eventCreateChange<EntityReference>(identity(event.operationId), {
							occurredAt: event.occurredAt,
							eventSchemaSlug: event.eventSchemaSlug,
							properties: yield* withRunKeys(event.properties, schemaOf(event)),
							session: event.sessionEntityAlias
								? yield* entity(event.sessionEntityAlias)
								: undefined,
							entity:
								event.subjectEntityId === undefined
									? yield* entity(event.entityAlias)
									: { kind: "existing", entityId: EntityId.make(event.subjectEntityId) },
						});
					}),
			),
		},
		entities: {
			references: item.entities.flatMap((intent) => {
				const entityId = resolved.get(intent.alias);
				return entityId === undefined || intent.match
					? []
					: [
							{
								entityId,
								key: intent.alias,
								entitySchemaSlug: intent.entitySchemaSlug,
								itemIdentity: identity(intent.operationId),
							},
						];
			}),
			creates: [
				...item.entities.flatMap((intent) => {
					const prefer = resolved.get(intent.alias);
					if (prefer !== undefined && !intent.match) {
						return [];
					}
					const scope = intent.scope ? { scope: intent.scope } : {};
					const required = intent.existingOnly === true;
					let match;
					if (intent.entityId) {
						match = { ...scope, required, entityId: EntityId.make(intent.entityId) };
					} else if (intent.match) {
						match = {
							...scope,
							required,
							name: intent.match.name,
							properties: intent.match.properties,
							nameNormalization: intent.match.nameNormalization ?? "exact",
							...(prefer === undefined ? {} : { prefer }),
						};
					}
					return [
						{
							name: intent.name,
							key: intent.alias,
							entitySchemaSlug: intent.entitySchemaSlug,
							itemIdentity: identity(intent.operationId),
							properties: entityProperties.get(intent.alias) ?? intent.properties,
							...(match ? { match } : {}),
						},
					];
				}),
				...memberships.creates,
			],
		},
	} satisfies Changes;
});

/**
 * Resolves the item's provider entities, then commits the item as one change set. An event-group
 * record commits atomically; a standalone record's events have their own outcomes. The commit
 * records the run key of each entity that declares one.
 */
const writeGenericItem = Effect.fn("imports.writeGenericItem")(function* (
	item: GenericImportWriteItem,
	userId: UserId,
	index: number,
	definitions: GenericImportDefinitions,
	command: DomainLifecycleCommand,
	source: GenericImportSource,
	membershipFields: Readonly<Record<string, unknown>>,
	outcomes: ImportEventOutcomes,
	runKeys: RunKeys,
) {
	const owner = itemOwner(item, source);
	const writeItem = Effect.fnUntraced(function* () {
		if (
			command.causation.integrationId === undefined &&
			item.events.some((event) => event.coalescing)
		) {
			return yield* new ImportRunError({
				message: "Only admitted integrations can coalesce import events",
			});
		}
		const aliases = new Set<string>();
		for (const intent of item.entities) {
			if (aliases.has(intent.alias)) {
				return yield* new ImportRunError({
					message: `Duplicate import entity alias '${intent.alias}'`,
				});
			}
			aliases.add(intent.alias);
			if (intent.existingOnly && !intent.entityId && !intent.match && !intent.providerResolution) {
				return yield* new ImportRunError({
					message: `Required import entity '${intent.alias}' was not found`,
				});
			}
			if ((source.revision?.scope ?? "user") === "user" && intent.scope === "global") {
				return yield* new ImportRunError({
					message: "Import entity exceeds the invoking plugin's write authority",
				});
			}
		}
		for (const reference of [
			item.subjectEntityAlias,
			...(item.collectionMemberships ?? []).map(({ entityAlias }) => entityAlias),
		]) {
			if (typeof reference === "string" && !aliases.has(reference)) {
				return yield* unknownAlias(reference);
			}
		}
		const providers = item.entities.filter((intent) => intent.providerResolution);
		const resolved = new Map<string, EntityId>();
		for (const intent of providers) {
			const entityId = yield* resolveProviderEntity(
				intent,
				userId,
				genericImportOperationCommand(command, item, intent.operationId),
				stableStringify([command.causation.importRunId, "provider", intent.operationId]),
				owner,
			);
			if (entityId) {
				resolved.set(intent.alias, entityId);
			} else if (intent.existingOnly && !intent.entityId && !intent.match) {
				return yield* new GenericImportProviderError({
					stage: "provider_resolution",
					message: `Provider could not resolve import entity '${intent.alias}'`,
				});
			}
		}
		const committed = yield* makeActivity({
			success: ImportItemCommitted,
			name: `commit-generic-import-item-${index}`,
			error: Schema.Union([ImportRunError, PolicyRejected]),
			execute: Effect.gen(function* () {
				const declared = (operationId: string) =>
					genericImportOperationIdentity(command.causation.importRunId, item, operationId);
				return yield* (yield* ChangeSets).commit(
					yield* genericItemChanges(
						item,
						command,
						resolved,
						membershipFields,
						runKeys,
						definitions,
						owner,
					),
					genericImportRecordCommand(command, item),
					{
						...(yield* genericItemEvents(item, userId, definitions, owner, runKeys)),
						writer: kernelWriter(userId, owner),
						verbatimIdentities: { events: true, entities: true, relationships: true },
						importItem: yield* importItemCommit({
							...outcomes,
							runKeys: [
								...item.entities.flatMap(({ runKey, operationId, entitySchemaSlug }) =>
									runKey === undefined
										? []
										: [{ runKey, entitySchemaSlug, itemIdentity: declared(operationId) }],
								),
								...item.relationships.flatMap(({ runKey, operationId }) =>
									runKey === undefined
										? []
										: [
												{
													runKey,
													relationship: true as const,
													itemIdentity: declared(operationId),
												},
											],
								),
							],
						}),
					},
				);
			}).pipe(
				Effect.mapError((cause) =>
					cause instanceof PolicyRejected ? cause : toWorkflowError(cause),
				),
			),
		});
		const entityIds = new Map(
			committed.entities.map(({ entityId, itemIdentity }) => [itemIdentity, entityId]),
		);
		const written = new Map(
			item.entities.flatMap((intent) => {
				const entityId = entityIds.get(
					genericImportOperationIdentity(command.causation.importRunId, item, intent.operationId),
				);
				return entityId === undefined ? [] : [[intent.alias, entityId] as const];
			}),
		);
		return { committed, aliases: written, _tag: "ready" as const };
	});
	return yield* writeItem().pipe(
		Effect.catch((error) =>
			Effect.logWarning("Generic import item failed", error).pipe(
				Effect.as({ _tag: "failed" as const, reason: itemFailureReason(error) }),
			),
		),
	);
});

const GenericImportEventsCommitted = Schema.Struct({
	rejected: Schema.Array(Schema.Finite),
	events: Schema.NullOr(CreateEventsResponse),
});

/**
 * Commits consecutive event-only items as one independent-events change set, keyed by the first item
 * with events, with an outcome per event. An item its own commit would refuse as a whole, such as one
 * with an event of a declared event group, is left out and `rejected` by position.
 */
const writeGenericEvents = (
	items: ReadonlyArray<GenericImportWriteItem>,
	userId: UserId,
	index: number,
	definitions: GenericImportDefinitions,
	command: DomainLifecycleCommand,
	source: GenericImportSource,
	outcomesOf: (events: GenericImportWriteItem["events"]) => ImportEventOutcomes,
	runKeys: RunKeys,
) =>
	makeActivity({
		error: ImportRunError,
		success: GenericImportEventsCommitted,
		name: `commit-generic-import-events-${index}`,
		execute: Effect.gen(function* () {
			const rejected: Array<number> = [];
			const accepted: Array<GenericImportWriteItem> = [];
			for (const [position, item] of items.entries()) {
				if (item.events.length === 0) {
					continue;
				}
				const mode = yield* genericItemEvents(
					item,
					userId,
					definitions,
					itemOwner(item, source),
					runKeys,
				).pipe(Effect.result);
				if (mode._tag === "Failure") {
					rejected.push(position);
				} else {
					accepted.push(item);
				}
			}
			const [first] = accepted;
			if (first === undefined) {
				return { rejected, events: null };
			}
			const changes = yield* Effect.forEach(accepted, (item) =>
				genericItemChanges(
					item,
					command,
					new Map(),
					{},
					runKeys,
					definitions,
					itemOwner(item, source),
				),
			);
			const record = genericImportRecordCommand(command, first);
			const committed = yield* (yield* ChangeSets).commit(
				{ events: { changes: changes.flatMap(({ events }) => events.changes) } },
				{ ...record, itemIdentity: stableStringify(["import-events", record.itemIdentity]) },
				{
					independentEvents: true,
					verbatimIdentities: { events: true },
					writer: kernelWriter(userId, source.owner),
					importItem: yield* importItemCommit(outcomesOf(accepted.flatMap(({ events }) => events))),
				},
			);
			return { rejected, events: committed.events };
		}).pipe(Effect.mapError(toWorkflowError)),
	});

/** The definitions a source writes: a plugin's from its pinned revision, the kernel's all the user has. */
const resolveGenericImportDefinitions = (userId: UserId, revision: null | ScriptPluginRevision) =>
	makeActivity({
		error: ImportRunError,
		success: DefinitionSnapshot,
		name: "resolve-generic-import-definitions",
		execute: Effect.flatMap(DefinitionRepository, (definitions) =>
			revision === null
				? definitions.getUserSnapshot(userId, { listed: false })
				: definitions.getSnapshotForContext(
						{ pluginId: revision.id, pluginRevisionId: revision.revisionId },
						userId,
					),
		).pipe(Effect.mapError(toWorkflowError)),
	});

export const runGenericImportChunk = Effect.fn("runGenericImportChunk")(
	function* (payload: typeof GenericImportChunkPayload.Type) {
		const keys = yield* IdempotencyKeys.make;
		if (!payload.command.accountUserId) {
			return yield* new ImportRunError({ message: "Ingestion account is missing" });
		}
		const scope: IngestionScope = { runId: payload.runId, userId: payload.userId };
		const repository = yield* ImportsRepository;
		const database = yield* DatabaseSession;
		const captures = yield* IngestionCaptures;
		const previous = yield* repository.getBatch(scope, payload.batchId);
		if (
			previous &&
			(previous.captureId !== payload.captureId ||
				previous.ordinal !== payload.ordinal ||
				previous.inputFingerprint !== payload.inputFingerprint)
		) {
			return yield* new ImportRunError({ message: "Ingestion batch identity changed" });
		}
		const capture = yield* repository.getCapture(scope, payload.captureId);
		if (capture?.payload?.checksum !== payload.inputFingerprint) {
			return yield* new ImportRunError({
				message: "Ingestion batch fingerprint does not match its capture",
			});
		}
		const chunk = yield* Schema.decodeEffect(Schema.fromJsonString(genericImportChunkSchema))(
			new TextDecoder().decode(
				yield* captures.read(scope, payload.captureId, INGESTION_CAPTURE_MAX_BYTES),
			),
		).pipe(Effect.mapError(toWorkflowError));
		if (previous?.state === "applied") {
			return yield* genericIngestionBatchResult(
				scope,
				previous,
				chunk,
				(yield* repository.getIngestionRunControl(scope))?.pluginInstallationId !== null,
			);
		}
		const batch = {
			summary: [],
			id: payload.batchId,
			ordinal: payload.ordinal,
			state: "pending" as const,
			captureId: payload.captureId,
			inputFingerprint: payload.inputFingerprint,
		};
		yield* makeActivity({
			error: ImportRunError,
			name: "register-ingestion-batch",
			execute: database
				.transaction(
					Effect.gen(function* () {
						yield* repository.registerBatch(scope, batch, genericImportChunkOperationIds(chunk));
						yield* repository.startBatch(scope, batch.id);
					}),
				)
				.pipe(Effect.mapError(toWorkflowError)),
		});
		const operations = genericIngestionOperations(chunk, scope.runId);
		const record = Effect.fnUntraced(function* (
			operation: IngestionOperation,
			result: "skipped" | "unsuccessful",
			reason: IngestionReason,
		) {
			const outcome = { ...operation, result, reason, inputFingerprint: payload.inputFingerprint };
			yield* makeActivity({
				error: ImportRunError,
				name: `record-ingestion-result:${operation.operationId}`,
				execute: database
					.transaction(
						Effect.gen(function* () {
							yield* repository.recordOutcome(scope, outcome);
							yield* repository.recordIssue(
								scope,
								operationIssue(operation, result === "unsuccessful" ? "error" : "warning", reason),
							);
						}),
					)
					.pipe(Effect.mapError(toWorkflowError)),
			});
		});
		const sourceState = yield* (yield* ImportSourceStateStore)
			.load(scope)
			.pipe(Effect.mapError(toWorkflowError));
		const admitted = yield* repository.getIngestionRunControl(scope);
		const caller = payload.command.writeContext?.pluginRevision ?? null;
		const revision = sourceState.pluginRevision;
		if (
			revision === null
				? caller !== null
				: caller?.id !== sourceState.pluginId || !sameRevisionPin(caller, revision)
		) {
			return yield* new ImportRunError({
				message: "Generic import requires the original trusted caller authority",
			});
		}
		if (
			!admitted?.pins ||
			admitted.pluginInstallationId !== sourceState.pluginInstallationId ||
			admitted.pins.executionId !== payload.artifactOwnerExecutionId ||
			!samePluginPin(revision, admitted.pins) ||
			sourceState.pluginId !== (revision?.id ?? null)
		) {
			return yield* new ImportRunError({
				message: "Generic import caller does not match the admitted plugin pin",
			});
		}
		if (sourceState.pluginId !== null) {
			const runtime = yield* PluginRuntimeResolver;
			const active = yield* runtime.findPluginAvailableToUser(payload.userId, sourceState.pluginId);
			if (active?.installationId !== sourceState.pluginInstallationId) {
				return yield* new ImportRunError({ message: "Generic import installation is unavailable" });
			}
		}
		const source: GenericImportSource = { revision, owner: definitionOwner(sourceState.pluginId) };
		const snapshot = yield* resolveGenericImportDefinitions(payload.userId, revision);
		const definitions = definitionLookup(snapshot);
		const collectionNames = chunk.items.flatMap((item) =>
			(item.collectionMemberships ?? []).map(({ collectionName }) => collectionName),
		);
		const membershipFields =
			collectionNames.length === 0
				? {}
				: yield* makeActivity({
						error: ImportRunError,
						name: "resolve-import-collections",
						success: Schema.Record(Schema.String, Schema.Unknown),
						execute: (yield* CollectionsService)
							.membershipFieldsByName(payload.userId, collectionNames)
							.pipe(Effect.mapError(toWorkflowError)),
					});
		for (const failure of chunk.failures) {
			const stage = failure.stage ?? "input_transformation";
			yield* record(genericIngestionFailureOperation(failure, scope.runId), "unsuccessful", {
				key: null,
				code: failureReasonByStage[stage].code,
				...(failure.detail === undefined
					? {}
					: { detail: definitionText(sourceState.pluginId, failure.detail) }),
			});
		}
		const runKeyNames = [...new Set(chunk.items.flatMap(itemRunKeys))];
		const runKeys = new Map<string, RunKeyEntity>(
			(runKeyNames.length === 0
				? []
				: yield* makeActivity({
						error: ImportRunError,
						name: "resolve-import-run-keys",
						success: Schema.Array(RunKeyEntry),
						execute: repository
							.runKeyEntities(scope, runKeyNames)
							.pipe(Effect.mapError(toWorkflowError)),
					})
			).map(({ runKey, ...entity }) => [runKey, entity]),
		);
		const operationOf = (operationId: string) =>
			operations.find((value) => value.operationId === operationId);
		const outcomesOf = (events: GenericImportWriteItem["events"]) => ({
			scope,
			inputFingerprint: payload.inputFingerprint,
			events: events.map(({ operationId }) => operationOf(operationId)),
		});
		const unsuccessful = (reason: IngestionReason, operationIds: Iterable<string>) => ({
			reason,
			failed: [...operationIds].flatMap((operationId) => operationOf(operationId) ?? []),
		});
		/**
		 * Records each operation that has neither a committed result nor an outcome `unsuccessful` with
		 * its code, while the run is running.
		 */
		const recordUnsuccessful = (
			index: number,
			failures: ReadonlyArray<ReturnType<typeof unsuccessful>>,
		) =>
			failures.every(({ failed }) => failed.length === 0)
				? Effect.void
				: makeActivity({
						error: ImportRunError,
						name: `record-unsuccessful-intents-${index}`,
						execute: database
							.transaction(
								Effect.gen(function* () {
									if ((yield* repository.getIngestionRunControl(scope))?.status !== "running") {
										return;
									}
									const candidates = failures.flatMap(({ failed }) => failed);
									const committed = new Set(
										(yield* keys.importItems({
											runId: scope.runId,
											userId: scope.userId,
											itemIdentities: candidates.map((operation) => operation.itemIdentity),
										})).map(({ itemIdentity }) => itemIdentity),
									);
									const recorded = yield* repository.recordedOutcomeIds(
										scope,
										candidates.map((operation) => operation.operationId),
									);
									for (const { reason, failed } of failures) {
										for (const operation of failed) {
											if (
												committed.has(operation.itemIdentity) ||
												recorded.has(operation.operationId)
											) {
												continue;
											}
											yield* repository.recordOutcome(scope, {
												...operation,
												reason,
												result: "unsuccessful",
												inputFingerprint: payload.inputFingerprint,
											});
											yield* repository.recordIssue(
												scope,
												operationIssue(operation, "error", reason),
											);
										}
									}
								}),
							)
							.pipe(Effect.mapError(toWorkflowError)),
					});
		const unresolved = stageReason("input_transformation");
		for (let position = 0; position < chunk.items.length;) {
			const run = yield* repository.getIngestionRunControl(scope);
			if (run?.status !== "running") {
				break;
			}
			const index = position;
			const events: Array<GenericImportWriteItem> = [];
			const failures: Array<ReturnType<typeof unsuccessful>> = [];
			for (let next = chunk.items[position]; next !== undefined; next = chunk.items[position]) {
				const resolved = resolveItemRunKeys(next, runKeys, scope.runId, source, definitions);
				if (resolved._tag === "refused" || !eventOnly(resolved.item)) {
					break;
				}
				events.push(resolved.item);
				failures.push(unsuccessful(unresolved, resolved.unresolved));
				position++;
			}
			if (events.length > 0) {
				const written = events.some((item) => item.events.length > 0)
					? yield* writeGenericEvents(
							events,
							payload.userId,
							index,
							definitions,
							payload.command,
							source,
							outcomesOf,
							runKeys,
						).pipe(Effect.result)
					: undefined;
				let offset = 0;
				for (const [eventsPosition, item] of events.entries()) {
					if (item.events.length === 0) {
						continue;
					}
					let failureReason: null | IngestionReason = stageReason("database_commit");
					if (written?._tag === "Success" && !written.success.rejected.includes(eventsPosition)) {
						const start = offset;
						offset += item.events.length;
						const failed = written.success.events?.outcomes.find(
							(outcome) =>
								outcome.status === "failed" && outcome.index >= start && outcome.index < offset,
						);
						failureReason = failed?.status === "failed" ? eventFailureReason(failed.reason) : null;
					}
					if (failureReason !== null) {
						failures.push(unsuccessful(failureReason, itemOperationIds(item)));
					}
				}
				yield* recordUnsuccessful(index, failures);
				continue;
			}
			const item = chunk.items[position];
			position++;
			if (item === undefined) {
				break;
			}
			const resolved = resolveItemRunKeys(item, runKeys, scope.runId, source, definitions);
			const partialGroup =
				resolved._tag === "resolved" &&
				item.events.some(({ operationId }) => resolved.unresolved.has(operationId)) &&
				item.events.some((event) =>
					groupedEvent(item, event, definitions, itemOwner(item, source), runKeys),
				);
			const written = resolved._tag === "resolved" && !partialGroup ? resolved.item : item;
			if (resolved._tag === "resolved" && !partialGroup) {
				failures.push(unsuccessful(unresolved, resolved.unresolved));
			}
			let outcome:
				| null
				| Effect.Success<ReturnType<typeof writeGenericItem>>
				| { readonly _tag: "failed"; readonly reason: IngestionReason } = null;
			if (resolved._tag === "refused" || partialGroup) {
				outcome = { _tag: "failed", reason: unresolved };
			} else if (
				genericImportItemIntents(written).length > 0 ||
				genericImportItemIntents(item).length === 0
			) {
				outcome = yield* writeGenericItem(
					written,
					payload.userId,
					index,
					definitions,
					payload.command,
					source,
					membershipFields,
					outcomesOf(written.events.filter((event) => event.coalescing === undefined)),
					runKeys,
				);
			}
			let failureReason: null | IngestionReason =
				outcome?._tag === "failed" ? outcome.reason : null;
			if (outcome?._tag === "ready") {
				const { aliases, committed } = outcome;
				for (const { alias, runKey, operationId, entitySchemaSlug } of written.entities) {
					const entityId = aliases.get(alias);
					if (runKey !== undefined && entityId !== undefined) {
						runKeys.set(runKey, {
							entityId,
							entitySchemaSlug,
							itemIdentity: genericImportOperationIdentity(scope.runId, written, operationId),
						});
					}
				}
				for (const { runKey, operationId } of written.relationships) {
					const itemIdentity = genericImportOperationIdentity(scope.runId, written, operationId);
					const relationshipId = committed.relationships.find(
						(relationship) => relationship.itemIdentity === itemIdentity,
					)?.relationshipId;
					if (runKey !== undefined && relationshipId !== undefined && relationshipId !== null) {
						runKeys.set(runKey, { itemIdentity, relationshipId });
					}
				}
				const entityOf = (reference: GenericImportEntityReference) =>
					typeof reference === "string"
						? aliases.get(reference)
						: runKeyEntity(runKeys, reference.runKey)?.entityId;
				const failure = committed.events.failure;
				failureReason ??= failure ? eventFailureReason(failure.reason) : null;
				const relationships = new Set(
					committed.relationships.map(({ itemIdentity }) => itemIdentity),
				);
				for (const { operationId } of written.collectionMemberships ?? []) {
					if (
						relationships.has(genericImportOperationIdentity(scope.runId, written, operationId))
					) {
						continue;
					}
					failureReason ??= { key: null, code: "membership-event-failed" };
					const operation = operationOf(operationId);
					if (operation) {
						yield* record(operation, "unsuccessful", {
							key: null,
							code: "membership-event-failed",
						});
					}
				}
				for (const [groupIndex, intent] of written.events.entries()) {
					const { coalescing } = intent;
					if (!coalescing) {
						continue;
					}
					const integrationId = payload.integrationId;
					if (!integrationId) {
						return yield* new ImportRunError({ message: "Missing event stream integration" });
					}
					const entityId =
						intent.subjectEntityId === undefined
							? entityOf(intent.entityAlias)
							: EntityId.make(intent.subjectEntityId);
					if (entityId === undefined) {
						continue;
					}
					const sessionEntityId = intent.sessionEntityAlias
						? entityOf(intent.sessionEntityAlias)
						: undefined;
					const eventSchemaSlug = EventSchemaSlug.make(intent.eventSchemaSlug);
					const result = yield* makeActivity({
						error: ImportRunError,
						success: CreateEventsResponse,
						name: `create-import-events-${written.itemIndex}-${groupIndex}`,
						execute: (yield* IntegrationEventWrites)
							.apply({
								coalescing,
								key: { entityId, integrationId, eventSchemaSlug, userId: payload.userId },
								identity: genericImportOperationIdentity(scope.runId, written, intent.operationId),
								command: {
									...payload.command,
									itemIdentity: stableStringify(["ingestion-event-group", [intent.operationId]]),
								},
								event: {
									entityId,
									eventSchemaSlug,
									occurredAt: intent.occurredAt,
									properties: intent.properties,
									...(sessionEntityId ? { sessionEntityId } : {}),
								},
							})
							.pipe(Effect.mapError(toWorkflowError)),
					});
					if (result.outcomes.some(({ status }) => status !== "written")) {
						yield* makeActivity({
							error: ImportRunError,
							name: `record-import-events-${written.itemIndex}-${groupIndex}`,
							execute: database
								.transaction(recordEventOutcomes(outcomesOf([intent]), result))
								.pipe(Effect.mapError(toWorkflowError)),
						});
					}
				}
			}
			if (failureReason !== null) {
				failures.push(unsuccessful(failureReason, itemOperationIds(written)));
			}
			yield* recordUnsuccessful(index, failures);
		}
		const summary = yield* makeActivity({
			error: ImportRunError,
			success: IngestionSummary,
			name: "project-ingestion-batch",
			execute: reconcileGenericIngestionBatch(scope, batch).pipe(Effect.mapError(toWorkflowError)),
		});
		const result = yield* genericIngestionBatchResult(
			scope,
			{ ...batch, summary },
			chunk,
			sourceState.pluginId !== null,
		);
		yield* forgetWorkflowSteps(payload.batchId);
		return result;
	},
	(effect, payload) =>
		effect.pipe(inWorkflowStepScope(payload.batchId), Effect.mapError(toWorkflowError)),
);

type GenericImportChunkRun = (
	payload: typeof GenericImportChunkPayload.Type,
) => Effect.Effect<
	Effect.Success<ReturnType<typeof runGenericImportChunk>>,
	ImportRunError,
	WorkflowEngine | WorkflowInstance
>;

/**
 * Applies a chunk in the plugin script's workflow that sent it. Chunks write through services that themselves need
 * scripts, so the runtime installs this once those exist.
 */
export class GenericImportChunks extends Context.Service<
	GenericImportChunks,
	{
		readonly apply: GenericImportChunkRun;
		readonly install: (run: GenericImportChunkRun) => Effect.Effect<void, never, Scope.Scope>;
	}
>()("@ryot-io/kernel-backend/modules/imports/generic-import-workflow/GenericImportChunks") {
	static readonly layer = Layer.effect(
		this,
		Effect.gen(function* () {
			const installed = yield* Ref.make(Option.none<GenericImportChunkRun>());
			return {
				install: (run) =>
					Effect.acquireRelease(Ref.set(installed, Option.some(run)), () =>
						Ref.set(installed, Option.none()),
					),
				apply: (payload) =>
					Effect.flatMap(Ref.get(installed), (run) =>
						Option.isNone(run) ? Effect.die("Import chunks are not installed") : run.value(payload),
					),
			};
		}),
	);
}

export const GenericImportChunksInstalledLive = Layer.effectDiscard(
	Effect.gen(function* () {
		const services =
			yield* Effect.context<
				Exclude<
					Effect.Services<ReturnType<typeof runGenericImportChunk>>,
					WorkflowEngine | WorkflowInstance
				>
			>();
		yield* (yield* GenericImportChunks).install((payload) =>
			runGenericImportChunk(payload).pipe(Effect.provideContext(services)),
		);
	}),
);
