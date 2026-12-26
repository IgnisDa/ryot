import { LocalMessage } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import {
	AutomationExecutionId,
	AutomationHookSlug,
	AutomationRunId,
	AutomationTriggerId,
	EntityId,
	EntitySchemaSlug,
	EventId,
	EventSchemaSlug,
	ImportRunId,
	IntegrationId,
	PluginConfigRevisionId,
	PluginId,
	PluginRevisionId,
	RelationshipId,
	RelationshipKey,
	RelationshipSchemaSlug,
	SandboxProviderId,
	SandboxScriptId,
	SignalSchemaSlug,
	UserId,
} from "../../schema/brands";
import { JsonValue } from "../../schema/json";
import { IsoUtcString, strictStruct } from "../../schema/utils";

const nonEmpty = Schema.String.pipe(Schema.check(Schema.isMinLength(1)));
const natural = Schema.Finite.pipe(
	Schema.check(Schema.makeFilter((n) => Number.isSafeInteger(n) && n >= 0)),
);
const positive = natural.pipe(Schema.check(Schema.isGreaterThan(0)));
const properties = Schema.Record(Schema.String, JsonValue);
const projectionName = Schema.Trim.pipe(Schema.check(Schema.isMinLength(1)));
const uniqueProjectionNames = Schema.Array(projectionName).pipe(
	Schema.check(
		Schema.makeFilter(
			(names) => new Set(names).size === names.length || "Expected unique projection names",
		),
	),
);

const compareProperty = strictStruct({
	property: projectionName,
	equality: Schema.Literals(["json", "unordered-array"]),
});
const uniqueCompareProperties = Schema.Array(compareProperty).pipe(
	Schema.check(
		Schema.makeFilter(
			(entries) =>
				new Set(entries.map(({ property }) => property)).size === entries.length ||
				"Expected unique compared properties",
		),
	),
);
const comparedPropertiesProjection = strictStruct({
	properties: uniqueProjectionNames,
	compareProperties: uniqueCompareProperties,
});
const projectionWithParentEntity = strictStruct({
	...comparedPropertiesProjection.fields,
	parentEntityProperties: uniqueProjectionNames,
});
const atLeastOneProjection = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
	strictStruct(fields).pipe(
		Schema.check(
			Schema.makeFilter(
				(projection) =>
					Object.values(projection).some((value) => value !== undefined) ||
					"Expected at least one input projection resource",
			),
		),
	);

export const AutomationAfterInputProjection = atLeastOneProjection({
	entity: Schema.optional(projectionWithParentEntity),
	event: Schema.optional(comparedPropertiesProjection),
	relationship: Schema.optional(projectionWithParentEntity),
	providerEntityImport: Schema.optional(Schema.Literal(true)),
	signal: Schema.optional(strictStruct({ properties: uniqueProjectionNames })),
});
export type AutomationAfterInputProjection = typeof AutomationAfterInputProjection.Type;
const policyResourceProjection = strictStruct({
	properties: uniqueProjectionNames,
	entityProperties: Schema.optional(uniqueProjectionNames),
	sessionEntityProperties: Schema.optional(uniqueProjectionNames),
});
export const AutomationPolicyInputProjection = atLeastOneProjection({
	event: Schema.optional(policyResourceProjection),
	entity: Schema.optional(policyResourceProjection),
	relationship: Schema.optional(policyResourceProjection),
});
export type AutomationPolicyInputProjection = typeof AutomationPolicyInputProjection.Type;

export const AutomationSource = Schema.Literals([
	"api",
	"import",
	"integration",
	"bootstrap",
	"provider-refresh",
	"automation",
	"scheduler",
]);
export type AutomationSource = typeof AutomationSource.Type;
/**
 * How soon work runs: a person is waiting for `interactive` work, a person asked for `requested` work
 * without waiting for it, such as an import, and nobody asked for `background` work.
 */
export const ExecutionLane = Schema.Literals(["interactive", "requested", "background"]);
export type ExecutionLane = typeof ExecutionLane.Type;
export const AutomationInitiator = Schema.Union([
	strictStruct({ id: UserId, kind: Schema.Literal("user") }),
	strictStruct({ id: IntegrationId, kind: Schema.Literal("integration") }),
	strictStruct({ id: Schema.NullOr(nonEmpty), kind: Schema.Literal("system") }),
]);
export type AutomationInitiator = typeof AutomationInitiator.Type;
export const AutomationCausation = strictStruct({
	depth: natural,
	lane: ExecutionLane,
	source: AutomationSource,
	initiator: AutomationInitiator,
	executionId: AutomationExecutionId,
	rootExecutionId: AutomationExecutionId,
	importRunId: Schema.optional(ImportRunId),
	parentRunId: Schema.NullOr(AutomationRunId),
	integrationId: Schema.optional(IntegrationId),
	parentTriggerId: Schema.NullOr(AutomationTriggerId),
	providerExecutionId: Schema.optional(AutomationExecutionId),
}).pipe(
	Schema.check(
		Schema.makeFilter(
			(value) =>
				((value.source !== "automation" ||
					(value.parentRunId !== null && value.parentTriggerId !== null && value.depth > 0)) &&
					(value.parentRunId === null || value.parentTriggerId !== null)) ||
				"Automation causation requires trusted parentage and positive depth",
		),
	),
);
export type AutomationCausation = typeof AutomationCausation.Type;

export const AutomationRetryPolicy = strictStruct({
	externalIdempotency: Schema.Literals(["none", "run-id"]),
	maxAttempts: positive.pipe(Schema.check(Schema.isLessThanOrEqualTo(10))),
	maxDelayMs: positive.pipe(Schema.check(Schema.isLessThanOrEqualTo(86_400_000))),
	initialDelayMs: positive.pipe(Schema.check(Schema.isLessThanOrEqualTo(3_600_000))),
}).pipe(
	Schema.check(
		Schema.makeFilter(
			(p) =>
				p.initialDelayMs <= p.maxDelayMs || "Initial retry delay must not exceed maximum delay",
		),
	),
);
export type AutomationRetryPolicy = typeof AutomationRetryPolicy.Type;
export const DEFAULT_AUTOMATION_RETRY_POLICY = {
	maxAttempts: 1,
	maxDelayMs: 60_000,
	initialDelayMs: 1_000,
	externalIdempotency: "none",
} as const satisfies AutomationRetryPolicy;

export const AutomationEntityDraft = strictStruct({
	properties,
	name: Schema.String,
	entitySchemaSlug: EntitySchemaSlug,
	externalId: Schema.NullOr(Schema.String),
	populatedAt: Schema.NullOr(IsoUtcString),
	providerId: Schema.NullOr(SandboxProviderId),
	entitySchemaPluginId: Schema.NullOr(PluginId),
});
export type AutomationEntityDraft = typeof AutomationEntityDraft.Type;
export const AutomationEntitySnapshot = strictStruct({
	...AutomationEntityDraft.fields,
	id: EntityId,
	createdAt: IsoUtcString,
	updatedAt: IsoUtcString,
});
export type AutomationEntitySnapshot = typeof AutomationEntitySnapshot.Type;

export const AutomationPopulationContext = strictStruct({
	rootPreviouslyPopulated: Schema.Boolean,
	batch: Schema.optional(
		strictStruct({
			id: nonEmpty,
			afterCount: natural,
			beforeCount: natural,
			createdCount: natural,
			deletedCount: natural,
			updatedCount: natural,
			isLeader: Schema.Boolean,
		}),
	),
	scopeEntity: strictStruct({
		id: AutomationEntitySnapshot.fields.id,
		name: AutomationEntitySnapshot.fields.name,
		entitySchemaSlug: AutomationEntitySnapshot.fields.entitySchemaSlug,
		entitySchemaPluginId: AutomationEntitySnapshot.fields.entitySchemaPluginId,
	}),
	parentEntity: Schema.optional(
		strictStruct({
			name: AutomationEntitySnapshot.fields.name,
			properties: AutomationEntitySnapshot.fields.properties,
			entitySchemaSlug: AutomationEntitySnapshot.fields.entitySchemaSlug,
			entitySchemaPluginId: AutomationEntitySnapshot.fields.entitySchemaPluginId,
		}),
	),
});
export type AutomationPopulationContext = typeof AutomationPopulationContext.Type;
export const LifecycleCommand = strictStruct({
	itemIdentity: nonEmpty,
	occurredAt: IsoUtcString,
	causation: AutomationCausation,
	accountUserId: Schema.NullOr(UserId),
	population: Schema.optional(AutomationPopulationContext),
}).pipe(
	Schema.check(
		Schema.makeFilter(
			(command) =>
				// Automation ownership comes from its trusted execution subject, not its initiator.
				command.causation.source === "automation" ||
				command.causation.initiator.kind !== "user" ||
				command.accountUserId === command.causation.initiator.id ||
				"User lifecycle commands require their account",
		),
	),
);
export type LifecycleCommand = typeof LifecycleCommand.Type;
export const AutomationEventDraft = strictStruct({
	properties,
	entityId: EntityId,
	occurredAt: IsoUtcString,
	eventSchemaSlug: EventSchemaSlug,
	entitySchemaSlug: EntitySchemaSlug,
	sessionEntityId: Schema.NullOr(EntityId),
	eventSchemaPluginId: Schema.NullOr(PluginId),
	entitySchemaPluginId: Schema.NullOr(PluginId),
});
export type AutomationEventDraft = typeof AutomationEventDraft.Type;
export const AutomationEventSnapshot = strictStruct({
	...AutomationEventDraft.fields,
	id: EventId,
	createdAt: IsoUtcString,
	updatedAt: IsoUtcString,
});
export type AutomationEventSnapshot = typeof AutomationEventSnapshot.Type;
export const AutomationRelationshipDraft = strictStruct({
	properties,
	sourceEntityId: EntityId,
	targetEntityId: EntityId,
	key: Schema.optionalKey(RelationshipKey),
	relationshipSchemaSlug: RelationshipSchemaSlug,
	relationshipSchemaPluginId: Schema.NullOr(PluginId),
});
export type AutomationRelationshipDraft = typeof AutomationRelationshipDraft.Type;
export const AutomationRelationshipSnapshot = strictStruct({
	...AutomationRelationshipDraft.fields,
	id: RelationshipId,
	createdAt: IsoUtcString,
	updatedAt: IsoUtcString,
});
export type AutomationRelationshipSnapshot = typeof AutomationRelationshipSnapshot.Type;

const mutationPayloads = <
	const Resource extends string,
	Draft extends Schema.Constraint,
	Snapshot extends Schema.Constraint,
>(
	resource: Resource,
	draft: Draft,
	snapshot: Snapshot,
) => ({
	request: {
		create: strictStruct({
			draft,
			resource: Schema.Literal(resource),
			category: Schema.Literal("request"),
			operation: Schema.Literal("create"),
		}),
		delete: strictStruct({
			draft: snapshot,
			resource: Schema.Literal(resource),
			category: Schema.Literal("request"),
			operation: Schema.Literal("delete"),
		}),
		update: strictStruct({
			draft,
			before: snapshot,
			resource: Schema.Literal(resource),
			category: Schema.Literal("request"),
			operation: Schema.Literal("update"),
		}),
	},
	change: {
		create: strictStruct({
			after: snapshot,
			category: Schema.Literal("change"),
			resource: Schema.Literal(resource),
			operation: Schema.Literal("create"),
		}),
		delete: strictStruct({
			before: snapshot,
			category: Schema.Literal("change"),
			resource: Schema.Literal(resource),
			operation: Schema.Literal("delete"),
		}),
		update: strictStruct({
			after: snapshot,
			before: snapshot,
			category: Schema.Literal("change"),
			resource: Schema.Literal(resource),
			operation: Schema.Literal("update"),
		}),
	},
});
const entityPayloads = mutationPayloads("entity", AutomationEntityDraft, AutomationEntitySnapshot);
const eventPayloads = mutationPayloads("event", AutomationEventDraft, AutomationEventSnapshot);
const relationshipPayloads = mutationPayloads(
	"relationship",
	AutomationRelationshipDraft,
	AutomationRelationshipSnapshot,
);
export const AutomationEntityCreateRequestPayload = entityPayloads.request.create;
const AutomationEntityUpdateRequestPayload = entityPayloads.request.update;
export const AutomationEntityDeleteRequestPayload = entityPayloads.request.delete;
export const AutomationEntityRequestPayload = Schema.Union([
	AutomationEntityCreateRequestPayload,
	AutomationEntityUpdateRequestPayload,
	AutomationEntityDeleteRequestPayload,
]);
export type AutomationEntityRequestPayload = typeof AutomationEntityRequestPayload.Type;
export const AutomationRelationshipRequestPayload = Schema.Union(
	Object.values(relationshipPayloads.request),
);
export type AutomationRelationshipRequestPayload = typeof AutomationRelationshipRequestPayload.Type;
const AutomationHookIdentity = strictStruct({
	hookSlug: AutomationHookSlug,
	pluginId: Schema.NullOr(PluginId),
});
type AutomationHookIdentity = typeof AutomationHookIdentity.Type;

export const AutomationEventCreateRequestPayload = eventPayloads.request.create;
export const AutomationEventUpdateRequestPayload = eventPayloads.request.update;
export const AutomationEventDeleteRequestPayload = eventPayloads.request.delete;
const AutomationEventRequestPayload = Schema.Union([
	AutomationEventCreateRequestPayload,
	AutomationEventUpdateRequestPayload,
	AutomationEventDeleteRequestPayload,
]);
type AutomationEventRequestPayload = typeof AutomationEventRequestPayload.Type;
export const AutomationRequestPayload = Schema.Union([
	...AutomationEntityRequestPayload.members,
	...AutomationEventRequestPayload.members,
	...AutomationRelationshipRequestPayload.members,
]);
export type AutomationRequestPayload = typeof AutomationRequestPayload.Type;
const withPopulation = <Fields extends Schema.Struct.Fields>(member: Schema.Struct<Fields>) =>
	strictStruct({ ...member.fields, population: Schema.optional(AutomationPopulationContext) });
const entityChanges = [
	withPopulation(entityPayloads.change.create),
	withPopulation(entityPayloads.change.update),
	withPopulation(entityPayloads.change.delete),
] as const;
const eventChanges = Object.values(eventPayloads.change);
const relationshipChanges = [
	withPopulation(relationshipPayloads.change.create),
	withPopulation(relationshipPayloads.change.update),
	withPopulation(relationshipPayloads.change.delete),
] as const;
export const AutomationEntityChangePayload = Schema.Union(entityChanges);
export type AutomationEntityChangePayload = typeof AutomationEntityChangePayload.Type;
export const AutomationEventChangePayload = Schema.Union(eventChanges);
export type AutomationEventChangePayload = typeof AutomationEventChangePayload.Type;
export const AutomationRelationshipChangePayload = Schema.Union(relationshipChanges);
export type AutomationRelationshipChangePayload = typeof AutomationRelationshipChangePayload.Type;
const AutomationProviderImportChangePayload = strictStruct({
	entityId: EntityId,
	externalId: nonEmpty,
	providerId: SandboxProviderId,
	category: Schema.Literal("change"),
	entitySchemaSlug: EntitySchemaSlug,
	operation: Schema.Literal("complete"),
	entitySchemaPluginId: Schema.NullOr(PluginId),
	resource: Schema.Literal("provider-entity-import"),
});
const batchChange = <
	const Resource extends "event" | "entity" | "relationship",
	Items extends Schema.Top,
>(
	resource: Resource,
	items: Items,
) =>
	strictStruct({
		resource: Schema.Literal(resource),
		category: Schema.Literal("change"),
		operation: Schema.Literal("batch"),
		items: Schema.Array(items).pipe(Schema.check(Schema.isMinLength(1))),
	});
export const AutomationBatchChangePayload = Schema.Union([
	batchChange("entity", AutomationEntityChangePayload),
	batchChange("event", AutomationEventChangePayload),
	batchChange("relationship", AutomationRelationshipChangePayload),
]);
export type AutomationBatchChangePayload = typeof AutomationBatchChangePayload.Type;
export const AutomationChangePayload = Schema.Union([
	...entityChanges,
	...eventChanges,
	...relationshipChanges,
	AutomationProviderImportChangePayload,
	...AutomationBatchChangePayload.members,
]);
export type AutomationChangePayload = typeof AutomationChangePayload.Type;
export const AutomationSignalPayload = strictStruct({
	properties,
	operation: Schema.Literal("emit"),
	category: Schema.Literal("signal"),
	resource: Schema.Literal("signal"),
	signalSchemaSlug: SignalSchemaSlug,
	actorUserId: Schema.NullOr(UserId),
	subjectEntityId: Schema.optional(EntityId),
	signalSchemaPluginId: Schema.NullOr(PluginId),
});
export type AutomationSignalPayload = typeof AutomationSignalPayload.Type;
export const AutomationAfterPayload = Schema.Union([
	AutomationChangePayload,
	AutomationSignalPayload,
]);
export type AutomationAfterPayload = typeof AutomationAfterPayload.Type;

const withChangedProperties = <Fields extends Schema.Struct.Fields>(
	member: Schema.Struct<Fields>,
) => strictStruct({ ...member.fields, changedProperties: uniqueProjectionNames });
const projectedMutationPayloads = <
	const Resource extends string,
	Draft extends Schema.Constraint,
	Snapshot extends Schema.Constraint,
>(
	payloads: ReturnType<typeof mutationPayloads<Resource, Draft, Snapshot>>,
) => ({
	change: { ...payloads.change, update: withChangedProperties(payloads.change.update) },
	request: { ...payloads.request, update: withChangedProperties(payloads.request.update) },
});
const projectedEntityPayloads = projectedMutationPayloads(entityPayloads);
const projectedEventPayloads = projectedMutationPayloads(eventPayloads);
const projectedRelationshipPayloads = projectedMutationPayloads(relationshipPayloads);
export const AutomationProjectedRequestPayload = Schema.Union([
	...Object.values(projectedEntityPayloads.request),
	...Object.values(projectedEventPayloads.request),
	...Object.values(projectedRelationshipPayloads.request),
]);
export type AutomationProjectedRequestPayload = typeof AutomationProjectedRequestPayload.Type;
const projectedEntityChanges = [
	withPopulation(projectedEntityPayloads.change.create),
	withPopulation(projectedEntityPayloads.change.update),
	withPopulation(projectedEntityPayloads.change.delete),
] as const;
const projectedEventChanges = Object.values(projectedEventPayloads.change);
const projectedRelationshipChanges = [
	withPopulation(projectedRelationshipPayloads.change.create),
	withPopulation(projectedRelationshipPayloads.change.update),
	withPopulation(projectedRelationshipPayloads.change.delete),
] as const;
const projectedChanges = [
	...projectedEntityChanges,
	...projectedEventChanges,
	...projectedRelationshipChanges,
] as const;
const AutomationProjectedBatchChangePayload = Schema.Union([
	batchChange("entity", Schema.Union(projectedEntityChanges)),
	batchChange("event", Schema.Union(projectedEventChanges)),
	batchChange("relationship", Schema.Union(projectedRelationshipChanges)),
]);
type AutomationProjectedBatchChangePayload = typeof AutomationProjectedBatchChangePayload.Type;
export const AutomationProjectedAfterPayload = Schema.Union([
	...projectedChanges,
	AutomationProviderImportChangePayload,
	...AutomationProjectedBatchChangePayload.members,
	AutomationSignalPayload,
]);
export type AutomationProjectedAfterPayload = typeof AutomationProjectedAfterPayload.Type;
export const AutomationTriggerPayload = Schema.Union([
	AutomationChangePayload,
	AutomationSignalPayload,
]);
export type AutomationTriggerPayload = typeof AutomationTriggerPayload.Type;

export const AutomationTriggerKind = Schema.Union([
	strictStruct({
		category: Schema.Literal("change"),
		resource: Schema.Literals(["entity", "event", "relationship"]),
		operation: Schema.Literals(["create", "update", "delete", "batch"]),
	}),
	strictStruct({
		category: Schema.Literal("change"),
		operation: Schema.Literal("complete"),
		resource: Schema.Literal("provider-entity-import"),
	}),
	strictStruct({
		operation: Schema.Literal("emit"),
		category: Schema.Literal("signal"),
		resource: Schema.Literal("signal"),
	}),
]);
export type AutomationTriggerKind = typeof AutomationTriggerKind.Type;

export const AutomationBlockedReason = strictStruct({
	code: Schema.Literal("automation-limit-reached"),
	omittedHooks: Schema.Array(AutomationHookIdentity).pipe(Schema.check(Schema.isMaxLength(100))),
});
export const AutomationTrigger = strictStruct({
	id: AutomationTriggerId,
	createdAt: IsoUtcString,
	occurredAt: IsoUtcString,
	kind: AutomationTriggerKind,
	causation: AutomationCausation,
	scopeUserId: Schema.NullOr(UserId),
	payloadPrunedAt: Schema.NullOr(IsoUtcString),
	payload: Schema.NullOr(AutomationTriggerPayload),
	blockedReason: Schema.NullOr(AutomationBlockedReason),
}).pipe(
	Schema.check(
		Schema.makeFilter(
			(trigger) =>
				trigger.payload === null ||
				(trigger.kind.category === trigger.payload.category &&
					trigger.kind.resource === trigger.payload.resource &&
					trigger.kind.operation === trigger.payload.operation) ||
				"Trigger summary must match its retained payload",
		),
	),
);
export type AutomationTrigger = typeof AutomationTrigger.Type;
export const AutomationTriggerRecipient = strictStruct({
	userId: UserId,
	triggerId: AutomationTriggerId,
});
export type AutomationTriggerRecipient = typeof AutomationTriggerRecipient.Type;
export const AutomationRunStatus = Schema.Literals([
	"queued",
	"running",
	"succeeded",
	"failed",
	"skipped",
]);
export type AutomationRunStatus = typeof AutomationRunStatus.Type;
export const AutomationFailureKind = Schema.Literals([
	"sandbox-timeout",
	"sandbox-infrastructure",
	"resource-unavailable",
	"invalid-input",
	"invalid-output",
	"missing-artifact",
	"business-failure",
	"external-uncertain-outcome",
]);
export type AutomationFailureKind = typeof AutomationFailureKind.Type;
const automationDurationMs = Schema.Finite.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)));
const AutomationRunTiming = strictStruct({
	totalMs: automationDurationMs,
	executionMs: automationDurationMs,
});
type AutomationRunTiming = typeof AutomationRunTiming.Type;
export const AutomationRunSkipReason = strictStruct({
	code: Schema.Literals(["user-disabled", "owner-unavailable"]),
});
export type AutomationRunSkipReason = typeof AutomationRunSkipReason.Type;
const AutomationRunTargetOwners = Schema.Array(Schema.NullOr(PluginId));
const runFields = {
	id: AutomationRunId,
	scriptSlug: nonEmpty,
	queuedAt: IsoUtcString,
	hookName: Schema.String,
	scriptContentHash: nonEmpty,
	status: AutomationRunStatus,
	hookSlug: AutomationHookSlug,
	triggerId: AutomationTriggerId,
	artifactsExpireAt: IsoUtcString,
	executionUserId: Schema.NullOr(UserId),
	startedAt: Schema.NullOr(IsoUtcString),
	finishedAt: Schema.NullOr(IsoUtcString),
	targetOwners: AutomationRunTargetOwners,
	sandboxScriptId: Schema.NullOr(SandboxScriptId),
	skipReason: Schema.NullOr(AutomationRunSkipReason),
};
const runVariant = <Ownership extends Schema.Struct.Fields>(ownership: Ownership) =>
	strictStruct({ ...runFields, ...ownership });
export const AutomationPluginAfterRun = runVariant({
	pluginId: PluginId,
	pluginRevisionId: PluginRevisionId,
	pluginConfigRevisionId: PluginConfigRevisionId,
});
const kernelRun = runVariant({
	pluginId: Schema.Null,
	pluginRevisionId: Schema.Null,
	pluginConfigRevisionId: Schema.Null,
});
export const AutomationRun = Schema.Union([AutomationPluginAfterRun, kernelRun]).pipe(
	Schema.check(
		Schema.makeFilter(
			(run) =>
				run.sandboxScriptId !== null ||
				(run.status !== "queued" && run.status !== "running") ||
				"Pending execution requires the exact script artifact",
		),
	),
);
export type AutomationRun = typeof AutomationRun.Type;

const ScriptRunKind = Schema.Literals(["after-hook", "workflow", "assistant"]);
type ScriptRunKind = typeof ScriptRunKind.Type;
export const ScriptRunLog = strictStruct({
	message: Schema.String,
	attributes: Schema.optional(properties),
	level: Schema.Literals(["debug", "info", "warning", "error"]),
});
export type ScriptRunLog = typeof ScriptRunLog.Type;
const ScriptRunError = strictStruct({ code: nonEmpty, message: Schema.String });
type ScriptRunError = typeof ScriptRunError.Type;
/** One background script run's history: its pins, status, timing and bounded outcome. */
export const ScriptRun = strictStruct({
	id: Schema.String,
	kind: ScriptRunKind,
	scriptSlug: nonEmpty,
	queuedAt: IsoUtcString,
	scriptContentHash: nonEmpty,
	status: AutomationRunStatus,
	artifactsExpireAt: IsoUtcString,
	output: Schema.NullOr(JsonValue),
	pluginId: Schema.NullOr(PluginId),
	error: Schema.NullOr(ScriptRunError),
	hookName: Schema.NullOr(Schema.String),
	executionUserId: Schema.NullOr(UserId),
	startedAt: Schema.NullOr(IsoUtcString),
	finishedAt: Schema.NullOr(IsoUtcString),
	targetOwners: AutomationRunTargetOwners,
	timing: Schema.NullOr(AutomationRunTiming),
	hookSlug: Schema.NullOr(AutomationHookSlug),
	triggerId: Schema.NullOr(AutomationTriggerId),
	logs: Schema.NullOr(Schema.Array(ScriptRunLog)),
	sandboxScriptId: Schema.NullOr(SandboxScriptId),
	pluginRevisionId: Schema.NullOr(PluginRevisionId),
	failureKind: Schema.NullOr(AutomationFailureKind),
	skipReason: Schema.NullOr(AutomationRunSkipReason),
	pluginConfigRevisionId: Schema.NullOr(PluginConfigRevisionId),
});
export type ScriptRun = typeof ScriptRun.Type;

const policyInvocationFields = {
	occurredAt: IsoUtcString,
	hookSlug: AutomationHookSlug,
	causation: AutomationCausation,
	executionUserId: Schema.NullOr(UserId),
	hookMetadata: Schema.optional(JsonValue),
};
export const AutomationInvocationFields = {
	...policyInvocationFields,
	runId: AutomationRunId,
	triggerId: AutomationTriggerId,
};
export const AutomationInput = strictStruct({
	automation: strictStruct({
		...AutomationInvocationFields,
		payload: AutomationProjectedAfterPayload,
	}),
});
export type AutomationInput = typeof AutomationInput.Type;
export const AutomationPolicyReference = strictStruct({
	properties,
	/** The change creates the entity, so nothing related to it is stored yet. */
	created: Schema.Boolean,
	entitySchemaSlug: EntitySchemaSlug,
	entitySchemaPluginId: Schema.NullOr(PluginId),
});
export const AutomationPolicyInput = strictStruct({
	automation: strictStruct({
		...policyInvocationFields,
		payload: AutomationProjectedRequestPayload,
		references: Schema.optional(Schema.Record(EntityId, AutomationPolicyReference)),
	}),
});
export type AutomationPolicyInput = typeof AutomationPolicyInput.Type;
export const AutomationPolicyBatchInput = strictStruct({
	items: Schema.Array(
		strictStruct({ itemIdentity: nonEmpty, payload: AutomationProjectedRequestPayload }),
	),
	automation: strictStruct({
		...policyInvocationFields,
		references: Schema.optional(Schema.Record(EntityId, AutomationPolicyReference)),
	}),
});
export type AutomationPolicyBatchInput = typeof AutomationPolicyBatchInput.Type;
const policyPropertiesPatch = strictStruct({
	remove: uniqueProjectionNames,
	set: Schema.Record(projectionName, JsonValue),
}).pipe(
	Schema.check(
		Schema.makeFilter((patch) => {
			const setProperties = Object.keys(patch.set);
			if (setProperties.length === 0 && patch.remove.length === 0) {
				return "Expected a non-empty property patch";
			}
			return (
				patch.remove.every((property) => !Object.hasOwn(patch.set, property)) ||
				"Property patch set and remove entries must not overlap"
			);
		}),
	),
);
const policyDraft = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
	strictStruct(fields).pipe(
		Schema.check(
			Schema.makeFilter(
				(draft) =>
					Object.values(draft).some((value) => value !== undefined) ||
					"Expected a non-empty policy draft patch",
			),
		),
	);
export const AutomationPolicyPatch = Schema.Union([
	strictStruct({
		resource: Schema.Literal("entity"),
		draft: policyDraft({
			properties: Schema.optional(policyPropertiesPatch),
			name: Schema.optional(AutomationEntityDraft.fields.name),
		}),
	}),
	strictStruct({
		resource: Schema.Literal("event"),
		draft: policyDraft({
			properties: Schema.optional(policyPropertiesPatch),
			occurredAt: Schema.optional(AutomationEventDraft.fields.occurredAt),
			sessionEntityId: Schema.optional(AutomationEventDraft.fields.sessionEntityId),
		}),
	}),
	strictStruct({
		resource: Schema.Literal("relationship"),
		draft: policyDraft({ properties: Schema.optional(policyPropertiesPatch) }),
	}),
]);
export type AutomationPolicyPatch = typeof AutomationPolicyPatch.Type;
export const AutomationPolicyOutput = Schema.Union([
	strictStruct({ action: Schema.Literal("allow") }),
	strictStruct({ reason: LocalMessage, action: Schema.Literal("reject") }),
	strictStruct({ patch: AutomationPolicyPatch, action: Schema.Literal("transform") }),
]);
export type AutomationPolicyOutput = typeof AutomationPolicyOutput.Type;
export const AutomationPolicyBatchOutput = strictStruct({
	items: Schema.Array(strictStruct({ itemIdentity: nonEmpty, decision: AutomationPolicyOutput })),
});
export type AutomationPolicyBatchOutput = typeof AutomationPolicyBatchOutput.Type;
