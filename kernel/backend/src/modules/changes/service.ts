import { BadRequest, DbError, NotFound, ValidationFailed } from "@ryot-io/contract/errors";
import {
	ChangeSet,
	type ChangeSetSummary,
	type CommittedChanges,
} from "@ryot-io/contract/modules/changes/change-set";
import { PolicyRejected, PolicyUnavailable } from "@ryot-io/contract/modules/changes/policies";
import {
	EntityBadRequest,
	EntityNotFound,
	EntityStale,
} from "@ryot-io/contract/modules/entities/schemas";
import { EntityUserDataBadRequest } from "@ryot-io/contract/modules/entity-user-data/schemas";
import {
	CreateEventsResponse,
	EventBadRequest,
	EventCreateItemError,
	type EventCreateItemOutcome,
	EventStale,
} from "@ryot-io/contract/modules/events/schemas";
import {
	NotificationAdmissionConflictError,
	NotificationAdmissionUnavailableError,
} from "@ryot-io/contract/modules/notifications/schemas";
import {
	type DefinitionOwner,
	definitionOwner,
	definitionOwnerPluginId,
} from "@ryot-io/contract/modules/plugins/references";
import {
	RelationshipBadRequest,
	RelationshipNotFound,
} from "@ryot-io/contract/modules/relationships/schemas";
import { sandboxSubjectUserId } from "@ryot-io/contract/modules/scripts/schemas";
import {
	EntityId,
	EntitySchemaSlug,
	type EventId,
	EventSchemaSlug,
	RelationshipSchemaSlug,
	type SandboxProviderId,
	SignalSchemaSlug,
	type UserId,
} from "@ryot-io/contract/schema/brands";
import { jsonValueEquals, stableStringify } from "@ryot-io/ts-utils/json";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { Context, DateTime, Effect, Function, Layer, Ref, Result, Schema } from "effect";
import { zip } from "effect/Array";

import { ManagedAssetReferenceRejected } from "#lib/domain/managed-asset-writes";
import { lifecycleTrigger } from "#modules/automations/lifecycle/command";
import { LifecyclePlanner } from "#modules/automations/lifecycle/planning";
import {
	applyPolicies,
	type LifecyclePolicies,
	type MatchedPolicyChunk,
	type PolicyDecisions,
	policyFailureReason,
	unchangedPolicies,
	unmatchedPolicies,
} from "#modules/automations/lifecycle/policies";
import { SignalEmissionService } from "#modules/automations/signal-service";
import { DefinitionCatalog } from "#modules/definitions/catalog";
import { DefinitionReadUnavailable } from "#modules/definitions/read-context";
import { FoldMarks } from "#modules/derived-values/marks";
import type { PreparedEntityCreate } from "#modules/entities/prepared-entity-create";
import { PopulationRequestJob } from "#modules/entities/providers/population-request-job";
import { EntitiesRepository } from "#modules/entities/repository";
import {
	acceptEntityPolicies,
	EntitiesService,
	entityDeleteEvents,
	EntityMatchAppeared,
	type EntityPolicyAcceptance,
	entityPolicyItems,
	entitySaveDraft,
	matchEntityPolicies,
} from "#modules/entities/service";
import { EntityUserDataService } from "#modules/entities/user-data/service";
import {
	type DomainLifecycleCommand,
	DomainWriteChecks,
	DomainWriteConflict,
	kernelCollectionLifecycleCommand,
} from "#modules/entities/write-context";
import { eventReferenceBadRequest } from "#modules/events/event-references";
import {
	acceptedEventBatches,
	type EventMutation,
	EventMutations,
	eventPolicyItems,
	matchesExpectedFields,
	matchEventPolicies,
	type PreparedEventChanges,
} from "#modules/events/mutations";
import { EventsRepository } from "#modules/events/repository";
import {
	type CommitReceipt,
	idempotencyIdentity,
	IdempotencyKeys,
	keyedReceipt,
	unrecorded,
} from "#modules/mutations/idempotency";
import { NotificationsService } from "#modules/notifications/service";
import {
	impactTargetDefinition,
	type SchemaDataImpact,
	type SchemaImpactTarget,
} from "#modules/plugins/packages/schema-evolution";
import {
	PluginUserSettingsPatchError,
	PluginUserSettingsWriter,
} from "#modules/plugins/preferences/user-settings-writer";
import { declareExplicitRelationships } from "#modules/relationships/explicit-writes";
import type { RelationshipWriteResult } from "#modules/relationships/mutation-support";
import {
	acceptRelationshipPolicies,
	matchRelationshipPolicies,
	preparedRelationshipEntityIds,
	type PreparedUserRelationship,
	type UserRelationshipChange,
	type UserRelationshipMode,
} from "#modules/relationships/prepared-mutations";
import { relationshipMutationLockKey } from "#modules/relationships/repository";
import { RelationshipsService } from "#modules/relationships/service";
import {
	isDryRunSubject,
	type PluginSchemaScope,
	type ScriptExecutionPrincipal,
} from "#modules/scripts/authorization/principal";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import type { PropertyRetirement } from "#platform/db/property-retirement";
import { DatabaseSession } from "#platform/db/session";
import { WritePreparation, WriteTransaction } from "#platform/db/write-transaction";
import { JobQueue } from "#platform/jobs/queue";

import {
	authorizeChangeSet,
	type ChangeSetAuthority,
	changeSetReferences,
	ChangeSetRejected,
	undeclaredSchema,
} from "./authority";
import {
	type Changes,
	changesParts,
	type ChangesWriter,
	type EntityReference,
	eventMutation,
	type GlobalEntityReference,
} from "./changes";
import { CommitConflict, commitConflicts } from "./conflict";
import {
	commitRejection,
	EventCreateRejected,
	policyOutcomes,
	rejectedOutcomes,
	sortedOutcomes,
	toCreateEventsResponse,
} from "./outcomes";
import {
	type CommitResult,
	emptyCommitResult,
	ImportItemCommitted,
	importItemCommitted,
} from "./receipts";
import { filterRepeatedImports } from "./repeated-imports";
import { changeSetSummary, emptySummaryNames } from "./summary";

export const ChangeSetFailure = Schema.Union([
	DbError,
	NotFound,
	BadRequest,
	ValidationFailed,
	CommitConflict,
	EntityBadRequest,
	EntityNotFound,
	EntityUserDataBadRequest,
	EventBadRequest,
	EventCreateItemError,
	RelationshipBadRequest,
	RelationshipNotFound,
	DomainWriteConflict,
	ManagedAssetReferenceRejected,
	DefinitionReadUnavailable,
	NotificationAdmissionConflictError,
	NotificationAdmissionUnavailableError,
	PolicyRejected,
	PolicyUnavailable,
	PluginUserSettingsPatchError,
	ChangeSetRejected,
]);

/** The account idempotency keys a commit's result may be held by. */
export type IdempotencyKind = "event-creates";

export type ChangeSetError = typeof ChangeSetFailure.Type;

/**
 * An import item's commit, held by the account's idempotency key under the command's item identity:
 * `lock` runs first in each of its transactions, and `recorded` with the result it records.
 */
export type ImportItemCommit = {
	readonly lock: (transaction: WriteTransaction) => Effect.Effect<void, DbError>;
	readonly recorded: (committed: ImportItemCommitted) => Effect.Effect<void, DbError>;
};

/**
 * How a commit runs. `writer` decides whose the changes are. `verbatimIdentities` keeps each entity
 * (global upserts included), event or relationship item's own identity rather than prefixing it with
 * the command's; `independentEvents` gives each event create its own outcome; `queueFolds` queues the
 * folds the commit marks whatever its lane.
 */
export type CommitOptions<E = never> = {
	readonly queueFolds?: true;
	readonly writer: ChangesWriter;
	readonly independentEvents?: true;
	readonly precondition?: CommitPrecondition<E>;
	readonly verbatimIdentities?: {
		readonly events?: true;
		readonly entities?: true;
		readonly relationships?: true;
	};
};

/**
 * What a commit answers, recorded at most once: a `receipt`'s value, the result an account
 * `idempotency` key holds, or an `importItem`'s.
 */
type ReceiptOptions<A> = {
	readonly importItem?: ImportItemCommit;
	readonly receipt?: CommitReceipt<CommitResult, A>;
	readonly idempotency?: { readonly key: string; readonly kind: IdempotencyKind };
};

/**
 * Durable state the commit consults: `check` runs before preparation and again in the commit
 * transaction after its catalog lock, each time given that transaction's `WriteTransaction`, where
 * false records an empty result and a failure fails the commit; `lock` runs first in each of those
 * transactions, before the catalog lock; `written` runs after every write of a commit that wrote
 * anything, with what it wrote, and its failure rolls the commit back.
 */
type CommitPrecondition<E> = {
	readonly written: (result: CommitResult) => Effect.Effect<void, E | DbError>;
	readonly lock?: (transaction: WriteTransaction) => Effect.Effect<void, DbError>;
	readonly check: (transaction: WriteTransaction) => Effect.Effect<boolean, E | DbError>;
};

type CommitWriter = {
	readonly owner: DefinitionOwner;
	readonly actorUserId: null | UserId;
	readonly scopeUserId: null | UserId;
	readonly providerId: null | SandboxProviderId;
	readonly script: null | {
		readonly authority: ChangeSetAuthority;
		readonly principal: ScriptExecutionPrincipal;
	};
};

class WrittenRefusal<E> {
	readonly refused: E;
	readonly _tag = "WrittenRefusal";
	constructor(refused: E) {
		this.refused = refused;
	}
}

const isScriptChangeSet = Schema.is(ChangeSet);

const isEmpty = (changes: Changes) => !changesParts.some(({ present }) => present(changes));

const scriptOnlyPart = (changes: Changes) =>
	changesParts.find(
		({ named, script, present }) =>
			script === true && (present(changes) || named?.(changes) === true),
	)?.part;

/** A part only a change set with a user writes; a create's match finds the user's entity. */
const userOnlyPart = (changes: Changes) =>
	changesParts.find(({ user, named, present }) => user === true && (named ?? present)(changes))
		?.part ??
	(changes.entities?.creates?.some((item) => item.match !== undefined) === true
		? "entities.creates"
		: undefined);

const kernelOwner = definitionOwner(null);

/** The owner of the schemas an item names: the kernel for a part `CollectionsService` built. */
const ownerOf = (writer: CommitWriter, item: { readonly kernelCollection?: true }) =>
	item.kernelCollection ? kernelOwner : writer.owner;

const entitySchemaOf = (
	writer: CommitWriter,
	item: { readonly kernelCollection?: true; readonly entitySchemaSlug: string },
) => ({ owner: ownerOf(writer, item), slug: EntitySchemaSlug.make(item.entitySchemaSlug) });

const relationshipSchemaOf = (
	writer: CommitWriter,
	item: { readonly kernelCollection?: true; readonly relationshipSchemaSlug: string },
) => ({
	owner: ownerOf(writer, item),
	slug: RelationshipSchemaSlug.make(item.relationshipSchemaSlug),
});

const itemCommand = (command: DomainLifecycleCommand, itemIdentity: string) => ({
	...command,
	itemIdentity: `${command.itemIdentity}:${itemIdentity}`,
});

const prefixed =
	(prefix: string) =>
	(change: EventMutation): EventMutation => ({
		...change,
		itemIdentity: `${prefix}:${change.itemIdentity}`,
	});

const rootRequired = () => new EventBadRequest({ reason: { code: "root-entity-required" } });

const upsertKey = (entitySchemaSlug: string, externalId: string) =>
	stableStringify([entitySchemaSlug, externalId]);

const upsertedKey = (
	entitySchemaSlug: string,
	externalId: string,
	providerId: undefined | SandboxProviderId,
) => stableStringify([entitySchemaSlug, externalId, providerId ?? null]);

const wroteAnything = (result: CommitResult) =>
	result.signals.length > 0 ||
	result.retired.length > 0 ||
	result.entities.length > 0 ||
	result.deleted.length > 0 ||
	result.cleared.length > 0 ||
	result.merged.length > 0 ||
	result.committed.events.length > 0 ||
	result.relationships.some(({ operation }) => operation !== "noop");

const retirementOrder: ReadonlyArray<SchemaDataImpact["kind"]> = [
	"type-removed",
	"property-removed",
	"values-removed",
	"default-backfilled",
	"settings-dropped",
];

const globalReferences = (group: NonNullable<Changes["globalRelationships"]>[number]) => [
	...(group.selector.type === "anchored" ? [group.selector.anchor] : []),
	...group.relationships.flatMap(({ source, target }) => [source, target]),
];

const upsertedReferenceKey = (
	reference: Extract<GlobalEntityReference, { readonly kind: "upserted" }>,
	writer: CommitWriter,
) =>
	upsertedKey(
		reference.entitySchemaSlug,
		reference.externalId,
		reference.providerId ?? writer.providerId ?? undefined,
	);

/**
 * The change set's global entity upserts, each under its own provider or the writer's. A global
 * relationship naming an entity the change set does not upsert fails the change set.
 */
const globalEntityUpserts = Effect.fnUntraced(function* (input: Changes, writer: CommitWriter) {
	const writerProvider = writer.providerId ?? undefined;
	const globalEntities = yield* Effect.forEach(input.globalEntities ?? [], (item) => {
		const provider =
			item.provider ??
			(writerProvider === undefined
				? undefined
				: { updateExisting: false, providerId: writerProvider });
		return provider === undefined
			? Effect.fail(
					new ChangeSetRejected({
						part: "globalEntities",
						message: "Global entity upserts require a provider",
					}),
				)
			: Effect.succeed({ ...item, provider, entitySchema: entitySchemaOf(writer, item) });
	});
	const upserted = new Set(
		globalEntities.map((item) =>
			upsertedKey(item.entitySchemaSlug, item.externalId, item.provider.providerId),
		),
	);
	const unresolved = (input.globalRelationships ?? [])
		.flatMap(globalReferences)
		.find(
			(reference) =>
				reference.kind === "upserted" && !upserted.has(upsertedReferenceKey(reference, writer)),
		);
	if (unresolved) {
		return yield* new ChangeSetRejected({
			part: "globalRelationships",
			message: "A global relationship names an entity the change set does not upsert",
		});
	}
	return globalEntities;
});

type PreparedEventChange = PreparedEventChanges["items"][number];

type EntitySave = { readonly itemIdentity: string; readonly prepared: Prepared<"prepareSave"> };

type PreparedRelationship = {
	readonly itemIdentity: string;
	readonly prepared: null | PreparedUserRelationship;
};

type EntityResolver = (
	reference: EntityReference,
) => Effect.Effect<EntityId, EventBadRequest | ChangeSetRejected>;

type Prepared<K extends keyof EntitiesService["Service"]> = Effect.Success<
	ReturnType<EntitiesService["Service"][K]>
>;

type PreparedUserData<K extends keyof EntityUserDataService["Service"]> = Effect.Success<
	ReturnType<EntityUserDataService["Service"][K]>
>;

type EventBatch = {
	readonly validated: PolicyDecisions;
	readonly prepared: PreparedEventChanges;
	readonly command: DomainLifecycleCommand;
};

/** One user's event changes: the change set's own, or an entity delete's cascade to another user. */
type EventGroup = {
	readonly main: boolean;
	readonly userId: UserId;
	readonly command: DomainLifecycleCommand;
	readonly changes: ReadonlyArray<EventMutation>;
};

type ValidatedPolicies = {
	readonly entities: EntityPolicyAcceptance;
	/** The outcomes of independent creates that failed preparation. */
	readonly kept: ReadonlyArray<EventCreateItemOutcome>;
	readonly relationships: ReadonlyArray<{ readonly decisions: PolicyDecisions }>;
	readonly entityPolicies: ReadonlyArray<{ readonly decisions: PolicyDecisions }>;
	readonly events: ReadonlyArray<{
		readonly group: EventGroup;
		readonly prepared: PreparedEventChanges;
		readonly chunks: ReadonlyArray<{
			readonly decisions: PolicyDecisions;
			readonly items: ReadonlyArray<PreparedEventChange>;
		}>;
	}>;
};

type PreparedChanges = {
	readonly input: Changes;
	readonly writer: CommitWriter;
	readonly entityOf: EntityResolver;
	readonly rootId: EntityId | undefined;
	readonly command: DomainLifecycleCommand;
	readonly options: CommitOptions<unknown>;
	/** The root entity, then entity creates, references and updates. */
	readonly saves: ReadonlyArray<EntitySave>;
	readonly creates: ReadonlyMap<string, number>;
	readonly eventGroups: ReadonlyArray<EventGroup>;
	readonly ensures: undefined | Prepared<"prepareEnsures">;
	readonly deletes: ReadonlyArray<Prepared<"prepareDeletes">>;
	readonly relationships: ReadonlyArray<PreparedRelationship>;
	readonly clears: ReadonlyArray<PreparedUserData<"prepareClear">>;
	readonly merges: ReadonlyArray<PreparedUserData<"prepareMerge">>;
};

const requireUser = (userId: null | UserId) =>
	userId === null
		? Effect.die("A user part reached a change set without a user")
		: Effect.succeed(userId);

/**
 * An item's lifecycle command, under the command's item identity unless `verbatim`, and under the
 * kernel collection for a part `CollectionsService` built.
 */
const identityCommand = (
	command: DomainLifecycleCommand,
	verbatim: true | undefined,
	itemIdentity: string,
	part: { readonly kernelCollection?: true } = {},
) => {
	const itemScoped = verbatim ? { ...command, itemIdentity } : itemCommand(command, itemIdentity);
	return part.kernelCollection ? kernelCollectionLifecycleCommand(itemScoped) : itemScoped;
};

const entityResolver =
	(rootId: EntityId | undefined, keyed: ReadonlyMap<string, EntityId>): EntityResolver =>
	(reference) => {
		if (reference.kind === "existing") {
			return Effect.succeed(reference.entityId);
		}
		if (reference.kind === "keyed") {
			const keyedId = keyed.get(reference.key);
			return keyedId === undefined
				? Effect.fail(
						new ChangeSetRejected({
							part: "entities",
							message: `No entity has key ${reference.key}`,
						}),
					)
				: Effect.succeed(keyedId);
		}
		return rootId === undefined ? Effect.fail(rootRequired()) : Effect.succeed(rootId);
	};

const deleteGroups = (
	deletes: NonNullable<NonNullable<Changes["entities"]>["deletes"]>,
	writer: CommitWriter,
) => {
	const groups = new Map<
		string,
		{
			readonly preserveHistory: boolean;
			readonly ids: [EntityId, ...EntityId[]];
			readonly entitySchema: ReturnType<typeof entitySchemaOf>;
		}
	>();
	for (const item of deletes) {
		const entitySchema = entitySchemaOf(writer, item);
		const preserveHistory = item.preserveHistory === true;
		const key = stableStringify([entitySchema, preserveHistory]);
		const group = groups.get(key);
		if (group) {
			group.ids.push(item.entityId);
		} else {
			groups.set(key, { entitySchema, preserveHistory, ids: [item.entityId] });
		}
	}
	return groups;
};

/**
 * The change set's event groups: its own event changes, joined by its entity deletes' cascade to its
 * user and each clear's and merge's event changes, then each cascade to another user. A repeated
 * item identity or changed event fails the change set.
 */
const groupEventChanges = Effect.fnUntraced(function* (
	input: Changes,
	userId: null | UserId,
	command: DomainLifecycleCommand,
	eventChanges: ReadonlyArray<EventMutation>,
	cascades: ReturnType<typeof entityDeleteEvents>,
	userData: {
		readonly clears: ReadonlyArray<{ readonly events: ReadonlyArray<EventMutation> }>;
		readonly merges: ReadonlyArray<{ readonly events: ReadonlyArray<EventMutation> }>;
	},
) {
	const changes: EventMutation[] = [
		...eventChanges,
		...cascades.flatMap((cascade) =>
			cascade.userId === userId ? cascade.changes.map(prefixed("entity-delete")) : [],
		),
		...userData.clears.flatMap((prepared, index) =>
			prepared.events.map(prefixed(`entity-clear:${index}`)),
		),
		...userData.merges.flatMap((prepared, index) =>
			prepared.events.map(prefixed(`entity-merge:${index}`)),
		),
	];
	const eventIdentities = [
		...changes.map((item) => item.itemIdentity),
		...(input.relationships?.events ?? []).map((event) => event.itemIdentity),
	];
	if (new Set(eventIdentities).size !== eventIdentities.length) {
		return yield* new EventBadRequest({ reason: { code: "mutation-conflict" } });
	}
	const changedIds = changes.flatMap((item) => {
		if (item.kind === "create") {
			return [];
		}
		return [item.kind === "update" ? item.item.eventId : item.eventId];
	});
	if (new Set(changedIds).size !== changedIds.length) {
		return yield* new EventBadRequest({ reason: { code: "mutation-conflict" } });
	}
	const groups: ReadonlyArray<EventGroup> = [
		...(changes.length === 0
			? []
			: [{ changes, command, main: true, userId: yield* requireUser(userId) }]),
		...cascades.flatMap((cascade) =>
			cascade.userId === userId
				? []
				: [
						{
							main: false,
							userId: cascade.userId,
							command: cascade.command,
							changes: cascade.changes.map(prefixed("entity-delete")),
						},
					],
		),
	];
	return groups;
});

const createIndex = (prepared: PreparedChanges, itemIdentity: string) =>
	prepared.creates.get(itemIdentity) ?? -1;

const entityBatch = (command: DomainLifecycleCommand) => ({ command, identity: ["entities"] });

const savedDrafts = (saves: ReadonlyArray<EntitySave>, accept?: EntityPolicyAcceptance) =>
	Effect.map(
		Effect.forEach(saves, ({ prepared }) =>
			Effect.map(entitySaveDraft(prepared, accept), (draft) =>
				draft === null ? [] : [[prepared.entityId, draft] as const],
			),
		),
		(entries) => new Map(entries.flat()),
	);

const expectedFields = (input: Changes, eventId: EventId) => {
	for (const change of input.events?.changes ?? []) {
		if (change.kind === "delete" && change.eventId === eventId) {
			return change.expected;
		}
		if (change.kind === "update" && change.item.eventId === eventId) {
			return change.item.expected;
		}
	}
	return undefined;
};

/**
 * What settles a commit before it writes: the result a receipt recorded or a false precondition
 * records, or the precondition's refusal; null commits.
 */
const settledByReceipt = <A, E>(
	receipt: CommitReceipt<CommitResult, A>,
	transaction: WriteTransaction,
	precondition?: CommitPrecondition<E>,
) =>
	Effect.gen(function* (): Effect.fn.Return<
		null | { readonly value: A } | { readonly refused: E },
		DbError
	> {
		const stored = yield* receipt.load;
		if (stored !== null) {
			return { value: stored };
		}
		if (!precondition) {
			return null;
		}
		const checked = yield* precondition.check(transaction).pipe(
			Effect.map((holds) => ({ holds })),
			Effect.catchIf(
				(error): error is E => !(error instanceof DbError),
				(refused) => Effect.succeed({ refused }),
			),
		);
		if ("refused" in checked) {
			return checked;
		}
		return checked.holds ? null : { value: yield* receipt.record(emptyCommitResult) };
	});

/**
 * A script's reference to an entity or event it may not name. A clear or merge of one names entities
 * the user chose, so it is refused like a merge of entities of different schemas.
 */
const referenceRejected = (part: string, message: string) =>
	part === "entities.clears" || part === "entities.merges"
		? new EntityUserDataBadRequest({ reason: { code: "entity-schema-mismatch" } })
		: new ChangeSetRejected({ part, message });

// A create whose match appeared since preparation prepares again, so its match keeps that entity.
const rematchOnce = <A, E, R>(work: Effect.Effect<A, E | EntityMatchAppeared, R>) =>
	work.pipe(
		Effect.retry({ times: 1, while: (error) => error instanceof EntityMatchAppeared }),
		Effect.catchTag("EntityMatchAppeared", () =>
			Effect.fail(new CommitConflict({ reason: { code: "mutation-conflict" } })),
		),
	);

const settledOutcome = <A, E>(
	outcome: { readonly value: A } | { readonly refused: E },
): Effect.Effect<A, E> =>
	"refused" in outcome ? Effect.fail(outcome.refused) : Effect.succeed(outcome.value);

const undeclaredRejected = (slug: string) =>
	new ChangeSetRejected({
		part: "schemas",
		message: `Schema ${slug} is not declared by the writing plugin revision`,
	});

const keyedIdentity = (
	changes: Changes,
	writer: ChangesWriter,
	key: string,
	kind: "import-item" | IdempotencyKind,
) => {
	const userId =
		writer.kind === "kernel" ? writer.actorUserId : sandboxSubjectUserId(writer.principal.subject);
	return userId === null
		? Effect.die("A keyed commit requires a user")
		: Effect.succeed(idempotencyIdentity({ key, kind, userId, request: changes }));
};

export class ChangeSets extends Context.Service<ChangeSets>()(
	"@ryot-io/kernel-backend/modules/changes/service/ChangeSets",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const entities = yield* EntitiesService;
			const entityRows = yield* EntitiesRepository;
			const userData = yield* EntityUserDataService;
			const eventRows = yield* EventsRepository;
			const eventMutations = yield* EventMutations;
			const relationships = yield* RelationshipsService;
			const planner = yield* LifecyclePlanner;
			const writeChecks = yield* DomainWriteChecks;
			const settingsWriter = yield* PluginUserSettingsWriter;
			const signals = yield* SignalEmissionService;
			const notifications = yield* NotificationsService;
			const folds = yield* FoldMarks;
			const jobs = yield* JobQueue;
			const scripts = yield* SandboxRepository;
			const catalog = yield* DefinitionCatalog;
			const keys = yield* IdempotencyKeys.make;
			const policyContext = yield* Effect.context<
				DatabaseSession | LifecyclePolicies | EntitiesRepository
			>();
			const rejectForeignReferences = Effect.fnUntraced(function* (
				input: Changes,
				userId: UserId,
				pluginId: string,
				scope: PluginSchemaScope,
			) {
				const referenced = changeSetReferences(input);
				const entityOwners = yield* entityRows.getEntityScopes(
					referenced.entities.map(([, entityId]) => entityId),
				);
				const eventOwners = yield* eventRows.getEventOwners(
					referenced.events.map(([, eventId]) => eventId),
				);
				const relationshipOwners = yield* relationships.findUserRelationshipInputs(
					userId,
					referenced.relationships.map(([, relationshipId]) => relationshipId),
				);
				const foreign =
					referenced.entities.find(([, entityId]) => {
						const found = entityOwners.get(entityId);
						return found !== undefined && found.entitySchemaPluginId !== pluginId;
					}) ??
					referenced.events.find(([, eventId]) => {
						const found = eventOwners.get(eventId);
						return found !== undefined && found.eventSchemaPluginId !== pluginId;
					}) ??
					referenced.relationships.find(([, relationshipId]) => {
						const owner = relationshipOwners.get(relationshipId)?.relationshipSchema.owner;
						return owner !== undefined && (owner.kind !== "plugin" || owner.pluginId !== pluginId);
					});
				if (foreign) {
					const [part, id] = foreign;
					return yield* referenceRejected(part, `${id} belongs to another plugin`);
				}
				const undeclared = [...relationshipOwners.values()].find(
					({ relationshipSchema }) =>
						!scope.relationshipSchemaSlugs.includes(relationshipSchema.slug),
				);
				if (undeclared) {
					return yield* undeclaredRejected(undeclared.relationshipSchema.slug);
				}
				const otherUserEntity = referenced.entities.find(([, entityId]) => {
					const owner = entityOwners.get(entityId)?.entityUserId ?? null;
					return owner !== null && owner !== userId;
				});
				if (otherUserEntity) {
					return yield* new CommitConflict({
						reason: { code: "entity-not-found", entityIds: [otherUserEntity[1]] },
					});
				}
				const otherUserEvent = referenced.events.find(([, eventId]) => {
					const found = eventOwners.get(eventId);
					return found !== undefined && found.userId !== userId;
				});
				if (otherUserEvent) {
					return yield* new CommitConflict({
						reason: { code: "event-not-found", eventId: otherUserEvent[1] },
					});
				}
				const mismatched = referenced.entities.find(([, entityId, entitySchemaSlug]) => {
					const found = entityOwners.get(entityId);
					return (
						found !== undefined &&
						entitySchemaSlug !== undefined &&
						found.entitySchemaSlug !== entitySchemaSlug
					);
				});
				if (mismatched) {
					const [part, id, entitySchemaSlug] = mismatched;
					return yield* referenceRejected(part, `${id} is not a ${entitySchemaSlug} entity`);
				}
				return yield* Effect.void;
			});
			/**
			 * The root entity, entity creates, references and updates, each prepared under its item identity
			 * with the root first, and the entities they key.
			 */
			const prepareEntitySaves = Effect.fnUntraced(function* (
				preparation: WritePreparation,
				input: Changes,
				writer: CommitWriter,
				command: DomainLifecycleCommand,
				options: CommitOptions<unknown>,
			) {
				const { scopeUserId: userId } = writer;
				const verbatim = options.verbatimIdentities?.entities;
				const prepareEntitySave = (
					item: {
						readonly name: string;
						readonly properties: unknown;
						readonly kernelCollection?: true;
						readonly entitySchemaSlug: string;
						readonly populatedAt?: null | string;
					},
					itemIdentity: string,
					target: Parameters<typeof entities.prepareSave>[1]["target"],
				) =>
					entities
						.prepareSave(preparation, {
							target,
							name: item.name,
							scopeUserId: userId,
							properties: item.properties,
							entitySchema: entitySchemaOf(writer, item),
							lifecycle: identityCommand(command, verbatim, itemIdentity, item),
							...(item.populatedAt === undefined ? {} : { populatedAt: item.populatedAt }),
						})
						.pipe(Effect.map((prepared): EntitySave => ({ prepared, itemIdentity })));
				const root =
					input.entity === undefined
						? undefined
						: yield* prepareEntitySave(
								input.entity,
								input.entity.itemIdentity ?? "entity",
								input.entity.target,
							);
				const saves: EntitySave[] = root === undefined ? [] : [root];
				const keyed = new Map<string, EntityId>();
				const keySave = (key: string | undefined, save: EntitySave) => {
					saves.push(save);
					if (key === undefined) {
						return Effect.void;
					}
					if (keyed.has(key)) {
						return Effect.fail(
							new ChangeSetRejected({ part: "entities", message: `Entity key ${key} repeats` }),
						);
					}
					keyed.set(key, save.prepared.entityId);
					return Effect.void;
				};
				for (const [index, item] of (input.entities?.creates ?? []).entries()) {
					const itemIdentity = item.itemIdentity ?? `entity-create:${index}`;
					const { match } = item;
					const matched =
						match === undefined
							? null
							: yield* entities.prepareMatch(preparation, {
									match,
									userId: yield* requireUser(userId),
									entitySchema: entitySchemaOf(writer, item),
									lifecycle: identityCommand(command, verbatim, itemIdentity, item),
								});
					if (matched === null && match?.required === true) {
						return yield* new ChangeSetRejected({
							part: "entities.creates",
							message: `${itemIdentity} matches no entity`,
						});
					}
					yield* keySave(
						item.key,
						matched === null
							? yield* prepareEntitySave(item, itemIdentity, {
									kind: "create",
									...(item.provider ? { provider: item.provider } : {}),
									...(item.externalId === undefined ? {} : { externalId: item.externalId }),
									...(match === undefined || "entityId" in match ? {} : { unmatched: match }),
								})
							: { itemIdentity, prepared: matched },
					);
				}
				for (const [index, item] of (input.entities?.references ?? []).entries()) {
					const itemIdentity = item.itemIdentity ?? `entity-reference:${index}`;
					const prepared = yield* entities.prepareMatch(preparation, {
						userId: yield* requireUser(userId),
						match: { entityId: item.entityId },
						entitySchema: entitySchemaOf(writer, item),
						lifecycle: identityCommand(command, verbatim, itemIdentity),
					});
					if (prepared === null) {
						return yield* Effect.die("A referenced entity is outside the user's scope");
					}
					yield* keySave(item.key, { prepared, itemIdentity });
				}
				for (const item of sortBy(
					input.entities?.updates ?? [],
					(update) => update.target.entityId,
				)) {
					saves.push(
						yield* prepareEntitySave(
							item,
							item.itemIdentity ?? `entity-update:${item.target.entityId}`,
							item.target,
						),
					);
				}
				return { root, saves, keyed };
			});
			/**
			 * The change set's user relationship changes, each prepared under its item identity; a delete by
			 * ID of a relationship the user does not have prepares nothing.
			 */
			const prepareRelationshipWrites = Effect.fnUntraced(function* (
				preparation: WritePreparation,
				input: Changes,
				writer: CommitWriter,
				command: DomainLifecycleCommand,
				options: CommitOptions<unknown>,
				entityOf: EntityResolver,
				createdEntities: ReadonlyArray<PreparedEntityCreate>,
			) {
				const { scopeUserId: userId } = writer;
				const verbatim = options.verbatimIdentities?.relationships;
				const endpoints = Effect.fnUntraced(function* (relation: {
					readonly key?: string;
					readonly kernelCollection?: true;
					readonly source: EntityReference;
					readonly target: EntityReference;
					readonly relationshipSchemaSlug: string;
				}) {
					return {
						scope: "user" as const,
						userId: yield* requireUser(userId),
						relationshipSchema: relationshipSchemaOf(writer, relation),
						...(relation.key === undefined ? {} : { key: relation.key }),
						sourceEntityId: yield* entityOf(relation.source),
						targetEntityId: yield* entityOf(relation.target),
					};
				});
				const parts = input.relationships ?? {};
				const writes: ReadonlyArray<{
					readonly itemIdentity: string;
					readonly mode: UserRelationshipMode;
					readonly relation: NonNullable<(typeof parts)["updates"]>[number];
				}> = [
					...(parts.upserts ?? []).map((relation, index) => ({
						relation,
						itemIdentity: relation.itemIdentity ?? `relationship:${index}`,
						mode: relation.propertiesMode === "merge" ? ("merge" as const) : ("upsert" as const),
					})),
					...(parts.updates ?? []).map((relation, index) => ({
						relation,
						mode: "update" as const,
						itemIdentity: relation.itemIdentity ?? `relationship-update:${index}`,
					})),
					...(parts.ensures ?? []).map((relation, index) => ({
						relation,
						mode: "ensure" as const,
						itemIdentity: relation.itemIdentity ?? `relationship-ensure:${index}`,
					})),
				];
				const changes: Array<{
					readonly itemIdentity: string;
					readonly change: null | UserRelationshipChange;
				}> = [];
				for (const { mode, relation, itemIdentity } of writes) {
					changes.push({
						itemIdentity,
						change: {
							mode,
							expected: relation.expected ?? {},
							command: identityCommand(command, verbatim, itemIdentity, relation),
							input: { ...(yield* endpoints(relation)), properties: relation.properties },
						},
					});
				}
				const deletes = parts.deletes ?? [];
				const deletedIds = deletes.flatMap((relation) =>
					"relationshipId" in relation ? [relation.relationshipId] : [],
				);
				const byId =
					deletedIds.length === 0
						? undefined
						: yield* relationships.findUserRelationshipInputs(
								yield* requireUser(userId),
								deletedIds,
							);
				for (const [index, relation] of deletes.entries()) {
					const itemIdentity = relation.itemIdentity ?? `relationship-delete:${index}`;
					const deleted =
						"relationshipId" in relation
							? byId?.get(relation.relationshipId)
							: yield* endpoints(relation);
					changes.push({
						itemIdentity,
						change:
							deleted === undefined
								? null
								: {
										input: deleted,
										mode: "delete",
										command: identityCommand(command, verbatim, itemIdentity),
									},
					});
				}
				const prepared = changes.flatMap((item) =>
					item.change === null ? [] : [{ item, change: item.change }],
				);
				const tokens = new Map(
					prepared.length === 0
						? []
						: zip(
								prepared.map(({ item }) => item),
								yield* relationships.prepareUserChanges(
									preparation,
									prepared.map(({ change }) => change),
									createdEntities,
								),
							),
				);
				return changes.map((item): PreparedRelationship => ({
					itemIdentity: item.itemIdentity,
					prepared: tokens.get(item) ?? null,
				}));
			});
			const prepareEntityDeletes = (
				preparation: WritePreparation,
				input: Changes,
				writer: CommitWriter,
				command: DomainLifecycleCommand,
			) =>
				Effect.forEach(
					deleteGroups(input.entities?.deletes ?? [], writer).entries(),
					([key, { ids, entitySchema, preserveHistory }]) =>
						entities.prepareDeletes(
							preparation,
							ids,
							itemCommand(command, `entity-deletes:${key}`),
							{ entitySchema, preserveHistory, scopeUserId: writer.scopeUserId },
						),
				);
			/** The data clears and merges, leaving the relationships `written` names to the change set. */
			const prepareUserData = Effect.fnUntraced(function* (
				preparation: WritePreparation,
				input: Changes,
				writer: CommitWriter,
				command: DomainLifecycleCommand,
				written: ReadonlySet<string>,
			) {
				const schemaOf = ({ entitySchemaSlug }: { readonly entitySchemaSlug: null | string }) =>
					entitySchemaSlug === null ? null : entitySchemaOf(writer, { entitySchemaSlug });
				const clears = yield* Effect.forEach(
					(input.entities?.clears ?? []).entries(),
					([index, item]) =>
						Effect.flatMap(requireUser(writer.scopeUserId), (owner) =>
							userData.prepareClear(
								preparation,
								owner,
								{ entityId: item.entityId, entitySchema: schemaOf(item) },
								kernelCollectionLifecycleCommand(itemCommand(command, `entity-clear:${index}`)),
								written,
							),
						),
				);
				const merges = yield* Effect.forEach(
					(input.entities?.merges ?? []).entries(),
					([index, item]) =>
						Effect.flatMap(requireUser(writer.scopeUserId), (owner) =>
							userData.prepareMerge(
								preparation,
								owner,
								{
									mergeFrom: item.mergeFrom,
									mergeInto: item.mergeInto,
									entitySchema: schemaOf(item),
								},
								kernelCollectionLifecycleCommand(itemCommand(command, `entity-merge:${index}`)),
								written,
							),
						),
				);
				return { clears, merges };
			});
			/**
			 * Prepares a change set outside its commit: its entity saves, relationship changes, ensures,
			 * entity deletes, data clears and merges, then its event groups.
			 */
			const prepareChanges = Effect.fn("ChangeSets.prepareChanges")(function* (
				preparation: WritePreparation,
				input: Changes,
				writer: CommitWriter,
				command: DomainLifecycleCommand,
				options: CommitOptions<unknown>,
			) {
				if (input.entity === undefined && input.events?.expected !== undefined) {
					return yield* rootRequired();
				}
				const { root, saves, keyed } = yield* prepareEntitySaves(
					preparation,
					input,
					writer,
					command,
					options,
				);
				const entityOf = entityResolver(root?.prepared.entityId, keyed);
				const eventChanges = yield* Effect.forEach(input.events?.changes ?? [], (change) =>
					eventMutation(change, entityOf),
				);
				const relationshipWrites = yield* prepareRelationshipWrites(
					preparation,
					input,
					writer,
					command,
					options,
					entityOf,
					saves.flatMap((save) => (save.prepared.created ? [save.prepared.created] : [])),
				);
				const ensures = input.entities?.ensures?.length
					? yield* entities.prepareEnsures(
							preparation,
							yield* requireUser(writer.scopeUserId),
							input.entities.ensures.map(({ entitySchemaSlug, ...item }) => ({
								...item,
								entitySchema: entitySchemaOf(writer, { entitySchemaSlug }),
							})),
							itemCommand(command, "ensures"),
						)
					: undefined;
				const deletes = yield* prepareEntityDeletes(preparation, input, writer, command);
				const { clears, merges } = yield* prepareUserData(
					preparation,
					input,
					writer,
					command,
					new Set(
						relationshipWrites.flatMap(({ prepared }) =>
							prepared === null ? [] : [relationshipMutationLockKey(prepared.mutation.input)],
						),
					),
				);
				const eventGroups = yield* groupEventChanges(
					input,
					writer.scopeUserId,
					command,
					eventChanges,
					deletes.flatMap(entityDeleteEvents),
					{ clears, merges },
				);
				const creates = eventChanges.flatMap((change) =>
					change.kind === "create" ? [change.itemIdentity] : [],
				);
				return {
					input,
					saves,
					clears,
					merges,
					writer,
					command,
					options,
					deletes,
					ensures,
					entityOf,
					eventGroups,
					rootId: root?.prepared.entityId,
					relationships: relationshipWrites,
					creates: new Map(creates.map((itemIdentity, index) => [itemIdentity, index])),
				} satisfies PreparedChanges;
			});
			/**
			 * Matches every policy batch of the prepared changes in the transaction, preparing their event
			 * changes; `kept` holds the outcomes of independent creates that failed preparation.
			 */
			const planPolicies = Effect.fnUntraced(function* (
				prepared: PreparedChanges,
				transaction: WriteTransaction,
			) {
				const { writer, command, options } = prepared;
				const independent = options.independentEvents === true;
				const proposedEntities = Object.fromEntries(yield* savedDrafts(prepared.saves));
				const events = yield* Effect.forEach(prepared.eventGroups, (group) =>
					Effect.gen(function* () {
						const changes = yield* eventMutations
							.prepare(transaction, {
								userId: group.userId,
								command: group.command,
								changes: group.changes,
								...(group.main
									? {
											independent,
											proposedEntities,
											verbatimIdentities: options.verbatimIdentities?.events === true,
										}
									: {}),
							})
							.pipe(
								Effect.mapError((error) =>
									independent && error._tag !== "DbError"
										? new EventCreateRejected({
												kept: [],
												reason:
													error._tag === "EventCreateItemError"
														? error.reason
														: { code: "invalid-properties" },
											})
										: error,
								),
							);
						const chunks = yield* matchEventPolicies({
							transaction,
							prepared: changes,
							userId: group.userId,
							command: group.command,
						}).pipe(Effect.provideContext(policyContext));
						return { group, chunks, prepared: changes };
					}),
				);
				const relationshipTokens = [
					...prepared.relationships.flatMap((write) =>
						write.prepared === null ? [] : [write.prepared],
					),
					...[...prepared.clears, ...prepared.merges].flatMap(
						(userDataWrite) => userDataWrite.relationships,
					),
				];
				return {
					events,
					kept: (events.find(({ group }) => group.main)?.prepared.failures ?? []).map(
						({ reason, itemIdentity }) => ({
							reason,
							status: "failed" as const,
							index: createIndex(prepared, itemIdentity),
						}),
					),
					relationships:
						relationshipTokens.length === 0
							? []
							: yield* matchRelationshipPolicies({
									command,
									transaction,
									prepared: relationshipTokens,
									userId: yield* requireUser(writer.scopeUserId),
								}).pipe(Effect.provideContext(policyContext)),
					entities: yield* matchEntityPolicies({
						command,
						transaction,
						userId: writer.scopeUserId,
						items: [
							...prepared.saves.map(({ prepared: save }) => save),
							...(prepared.ensures === undefined ? [] : [prepared.ensures]),
							...prepared.deletes,
						].flatMap(entityPolicyItems),
					}).pipe(Effect.provideContext(policyContext)),
				};
			});
			type PlannedPolicies = Effect.Success<ReturnType<typeof planPolicies>>;
			/**
			 * Calls every matched policy outside any transaction. When one cannot run, an independent commit
			 * fails every create but those `planned.kept` holds.
			 */
			const validatePolicies = Effect.fnUntraced(function* (
				prepared: PreparedChanges,
				planned: PlannedPolicies,
			) {
				const independentPolicyFailure = <E extends PolicyRejected | PolicyUnavailable>(
					error: E,
				) =>
					prepared.options.independentEvents === true
						? new EventCreateRejected({
								kept: planned.kept,
								reason: { code: "policy-execution-failed" },
							})
						: error;
				const entityPolicies = yield* applyPolicies(planned.entities).pipe(
					Effect.provideContext(policyContext),
				);
				const acceptEntity = acceptEntityPolicies(entityPolicies);
				const accepted = yield* savedDrafts(prepared.saves, acceptEntity);
				const withAcceptedEntities = <T>(chunk: MatchedPolicyChunk<T>): MatchedPolicyChunk<T> => {
					const { references } = chunk.request;
					if (!Object.keys(references).some((id) => accepted.has(EntityId.make(id)))) {
						return chunk;
					}
					const current = Object.fromEntries(
						Object.entries(references).map(([id, draft]) => [
							id,
							accepted.get(EntityId.make(id)) ?? draft,
						]),
					);
					return {
						...chunk,
						request: { ...chunk.request, references: current },
						decisions: { ...chunk.decisions, references: current },
					};
				};
				const eventPolicies = yield* Effect.forEach(planned.events, (group) =>
					applyPolicies(group.chunks.map(withAcceptedEntities)).pipe(
						Effect.map((chunks) => ({ ...group, chunks })),
						Effect.provideContext(policyContext),
					),
				).pipe(
					Effect.catchTags({
						PolicyRejected: (error) => Effect.fail(independentPolicyFailure(error)),
						PolicyUnavailable: (error) => Effect.fail(independentPolicyFailure(error)),
					}),
				);
				return {
					entityPolicies,
					kept: planned.kept,
					events: eventPolicies,
					entities: acceptEntity,
					relationships: yield* applyPolicies(planned.relationships).pipe(
						Effect.provideContext(policyContext),
					),
				} satisfies ValidatedPolicies;
			});
			/**
			 * Each event group's accepted batches. An independent commit's main group keeps the creates its
			 * policies accepted, and `kept` adds the outcomes of those they skipped or failed.
			 */
			const eventBatches = Effect.fnUntraced(function* (
				prepared: PreparedChanges,
				validated: ValidatedPolicies,
			) {
				const { command, options } = prepared;
				const groups = yield* Effect.forEach(
					validated.events,
					({ group, chunks, prepared: events }) =>
						Effect.gen(function* () {
							if (!group.main || options.independentEvents !== true) {
								return {
									group,
									kept: [],
									batches: yield* acceptedEventBatches({
										chunks,
										prepared: events,
										command: group.command,
									}),
								};
							}
							const decided = chunks.map((chunk) => ({
								chunk,
								...policyOutcomes(chunk.decisions, (itemIdentity) =>
									createIndex(prepared, itemIdentity),
								),
							}));
							return {
								group,
								kept: decided.flatMap(({ outcomes }) => outcomes),
								batches: decided.flatMap(({ chunk, accepted }): ReadonlyArray<EventBatch> => {
									const items = chunk.items.filter((item) =>
										accepted.has(item.change.itemIdentity),
									);
									return items.length === 0
										? []
										: [{ command, validated: chunk.decisions, prepared: { ...events, items } }];
								}),
							};
						}),
				);
				return {
					groups: groups.map(({ group, batches }) => ({ group, batches })),
					kept: [...validated.kept, ...groups.flatMap(({ kept }) => kept)],
				};
			});
			/** Persists every entity save as one set, answering each saved entity under its item identity. */
			const persistSaves = Effect.fnUntraced(function* (
				prepared: PreparedChanges,
				transaction: WriteTransaction,
				acceptEntity: EntityPolicyAcceptance,
			) {
				const { saves } = prepared;
				if (saves.length === 0) {
					return [];
				}
				const saved = yield* entities.writeSaves(
					transaction,
					saves.map((save) => save.prepared),
					acceptEntity,
					entityBatch(prepared.command),
				);
				return yield* Effect.forEach(saves, ({ itemIdentity }, index) => {
					const entity = saved[index];
					return entity
						? Effect.succeed({ entity, itemIdentity })
						: Effect.die("A persisted entity save is missing its result");
				});
			});
			/**
			 * The source writes: the event groups' capture and the clears' and merges' locks and rechecks,
			 * then the entity saves, relationships, the events relationship changes record, events and
			 * baselines. An independent commit's write failure fails every create but those `kept` holds.
			 */
			const sourceWrites = Effect.fnUntraced(function* (
				prepared: PreparedChanges,
				transaction: WriteTransaction,
				batches: Effect.Success<ReturnType<typeof eventBatches>>,
				accept: ReturnType<typeof acceptRelationshipPolicies>,
				acceptEntity: EntityPolicyAcceptance,
			) {
				const { input, rootId, writer, command, options } = prepared;
				const { scopeUserId: userId } = writer;
				const { kept, groups } = batches;
				const independent = options.independentEvents === true;
				const pluginId = writer.script?.authority.pluginRevision?.id ?? null;
				const events: NonNullable<Changes["events"]> = input.events ?? { changes: [] };
				const userDataWrites = [...prepared.clears, ...prepared.merges];
				const main = groups.find(({ group }) => group.main)?.batches ?? [];
				const relationshipResults: Array<CommitResult["relationships"][number]> = [];
				const recorded: EventBatch[] = [];
				const sources =
					rootId !== undefined ||
					prepared.relationships.length > 0 ||
					userDataWrites.length > 0 ||
					groups.some(({ batches: groupBatches }) => groupBatches.length > 0);
				if (userId !== null && sources) {
					const scope = pluginId === null ? null : { pluginId, baselines: events.baselines ?? [] };
					const baselines = scope?.baselines ?? [];
					for (const baseline of baselines) {
						const visible = yield* entityRows.getByIdForUser({
							userId,
							entityId: baseline.entityId,
						});
						if (!visible || visible.entitySchemaPluginId !== pluginId) {
							return yield* new EventBadRequest({ reason: { code: "mutation-conflict" } });
						}
					}
					const references = [
						...new Set([
							...(rootId === undefined ? [] : [rootId]),
							...baselines.map((baseline) => baseline.entityId),
							...main.flatMap((batch) =>
								Object.keys(batch.validated.references).map((id) => EntityId.make(id)),
							),
							...prepared.relationships.flatMap((write) =>
								write.prepared === null ? [] : preparedRelationshipEntityIds(write.prepared),
							),
							...userDataWrites.flatMap((userDataWrite) => userDataWrite.entityIds),
						]),
					].sort();
					const lockedEntityIds = yield* eventMutations.captureGroups(transaction, {
						userId,
						batches: main,
						entityIds: references,
					});
					const lockedReferences = yield* entityRows.getMutationEntities(lockedEntityIds, true);
					for (const userDataWrite of userDataWrites) {
						yield* userDataWrite.lock(transaction);
					}
					if (scope) {
						for (const baseline of baselines) {
							if (!lockedReferences.has(baseline.entityId)) {
								return yield* new EntityStale({
									reason: { code: "entity-stale", entityId: baseline.entityId },
								});
							}
							const current = yield* eventRows.getScopeRevision({
								userId,
								entityId: baseline.entityId,
								eventSchemaPluginId: scope.pluginId,
							});
							if (baseline.revision !== current) {
								return yield* new EntityStale({
									reason: { code: "entity-stale", entityId: baseline.entityId },
								});
							}
						}
					}
					const expected = events.expected;
					if (expected && rootId !== undefined && pluginId !== null) {
						const current = yield* eventRows.listSessionEventIds({
							userId,
							sessionEntityId: rootId,
							eventSchemaPluginId: pluginId,
							eventSchemaSlug: expected.eventSchemaSlug,
						});
						if (!jsonValueEquals([...expected.eventIds].sort(), current)) {
							return yield* new EntityStale({ reason: { entityId: rootId, code: "entity-stale" } });
						}
					}
				}
				declareExplicitRelationships(
					transaction,
					prepared.relationships.flatMap(({ prepared: write }) =>
						write === null || write.mutation.mode === "delete" ? [] : [write.mutation.input],
					),
				);
				const saved = yield* persistSaves(prepared, transaction, acceptEntity);
				if (!sources) {
					return {
						entities: saved,
						relationships: relationshipResults,
						committed: { events: [] } satisfies CommittedChanges,
					};
				}
				if (userId !== null) {
					yield* eventMutations.lockPreparedChanges({ userId, batches: main });
					if (prepared.relationships.length > 0) {
						const batch = {
							command,
							identity: ["relationships"],
							resource: "relationship" as const,
						};
						yield* planner.prepareBatch(transaction, { ...batch, scopes: [userId] });
						const writes = prepared.relationships.flatMap((write) =>
							write.prepared === null ? [] : [{ write, token: write.prepared }],
						);
						const written: ReadonlyArray<RelationshipWriteResult> =
							writes.length === 0
								? []
								: yield* relationships.persistPrepared(
										transaction,
										yield* Effect.forEach(writes, ({ token }) => accept(token)),
										batch,
									);
						const results = new Map(
							zip(
								writes.map(({ write }) => write),
								written,
							),
						);
						for (const write of prepared.relationships) {
							const result = results.get(write);
							relationshipResults.push(
								result === undefined
									? { operation: "noop", relationship: null, itemIdentity: write.itemIdentity }
									: { ...result, itemIdentity: write.itemIdentity },
							);
						}
						yield* planner.planBatch(transaction, batch);
					}
					const recordedChanges: EventMutation[] = [];
					for (const event of input.relationships?.events ?? []) {
						const written = relationshipResults.find(
							({ itemIdentity }) => itemIdentity === event.relationship,
						);
						const properties = written === undefined ? null : event.properties(written);
						if (properties !== null) {
							recordedChanges.push({
								kind: "create",
								itemIdentity: event.itemIdentity,
								...(event.kernelCollection ? { kernelCollection: true } : {}),
								item: {
									properties,
									occurredAt: event.occurredAt,
									entityId: yield* prepared.entityOf(event.entity),
									eventSchemaSlug: EventSchemaSlug.make(event.eventSchemaSlug),
								},
							});
						}
					}
					if (recordedChanges.length > 0) {
						const recordedEvents = yield* eventMutations.prepare(transaction, {
							userId,
							command,
							changes: recordedChanges,
							verbatimIdentities: options.verbatimIdentities?.events === true,
						});
						recorded.push({
							command,
							prepared: recordedEvents,
							validated: unchangedPolicies(
								yield* eventPolicyItems(recordedEvents),
								recordedEvents.references,
							),
						});
					}
				}
				for (const { group, batches: groupBatches } of groups) {
					if (!group.main) {
						yield* eventMutations.lockPreparedChanges({
							userId: group.userId,
							batches: groupBatches,
						});
					}
				}
				const eventBatch = { command, identity: ["events"], resource: "event" as const };
				yield* planner.prepareBatch(transaction, {
					...eventBatch,
					scopes: [
						...new Set([
							...(userId === null ? [] : [userId]),
							...groups.map(({ group }) => group.userId),
						]),
					],
				});
				const persisted = Effect.gen(function* () {
					const results: Array<CommittedChanges["events"][number]> = [];
					let batchIndexOffset = 0;
					const persistedGroups =
						recorded.length === 0 || userId === null
							? groups
							: [
									...groups.filter(({ group }) => !group.main),
									{
										batches: [...main, ...recorded],
										group: { userId, command, main: true, changes: [] },
									},
								];
					for (const { group, batches: groupBatches } of persistedGroups) {
						const work = yield* eventMutations.persistBatches(transaction, {
							batchIndexOffset,
							batch: eventBatch,
							userId: group.userId,
							batches: groupBatches,
						});
						batchIndexOffset = work.batchIndexOffset;
						if (group.main) {
							results.push(...work.results);
						}
					}
					return results;
				});
				const written = yield* independent
					? persisted.pipe(
							Effect.mapError((error) =>
								error._tag === "EventStale" ||
								error._tag === "EventBadRequest" ||
								error._tag === "EventReferenceUnavailable"
									? new EventCreateRejected({ kept, reason: commitRejection(error) })
									: error,
							),
						)
					: persisted.pipe(Effect.catchTag("EventReferenceUnavailable", eventReferenceBadRequest));
				yield* planner.planBatch(transaction, eventBatch);
				const root = rootId === undefined ? undefined : saved[0]?.entity;
				const committed: CommittedChanges = {
					events: written,
					...(root === undefined ? {} : { entityId: root.id }),
				};
				return { committed, entities: saved, relationships: relationshipResults };
			});
			/**
			 * Applies a plugin's retirements to every user's rows: removed types first, then removed
			 * properties, removed values and backfilled defaults, which assume values were removed first,
			 * then user settings. Answers each impact that deleted or rewrote rows.
			 */
			const retire = Effect.fnUntraced(function* (
				transaction: WriteTransaction,
				pluginId: string,
				retirements: NonNullable<Changes["retirements"]>,
			) {
				const { manifest } = retirements;
				const protectedHistory = new ChangeSetRejected({
					part: "retirements",
					message: "The update would alter recorded history",
				});
				for (const impact of retirements.impacts) {
					if (
						impact.kind === "type-removed" &&
						impact.target.type === "entity" &&
						(yield* eventRows.hasLinkedEvents(pluginId, impact.target.slug))
					) {
						return yield* protectedHistory;
					}
				}
				const retired: Array<CommitResult["retired"][number]> = [];
				const propertyOf = (target: SchemaImpactTarget, property: string) => {
					const definition = impactTargetDefinition(manifest, target)?.propertiesSchema.fields[
						property
					];
					return definition
						? Effect.succeed(definition)
						: Effect.die(`A retirement names the undeclared property ${property}`);
				};
				const retireRows = (
					target: SchemaImpactTarget,
					retirement: PropertyRetirement | { readonly kind: "type-removed" },
				) => {
					if (target.type === "entity") {
						return entities.writeRetirement(
							transaction,
							{ pluginId, slug: target.slug },
							retirement,
						);
					}
					if (target.type === "relationship") {
						return relationships.writeRetirement({ pluginId, slug: target.slug }, retirement);
					}
					return eventRows.writeRetirement(
						transaction,
						{ pluginId, slug: target.slug, entitySchemaSlug: target.entity },
						retirement,
					);
				};
				for (const impact of sortBy(retirements.impacts, (item) =>
					retirementOrder.indexOf(item.kind),
				)) {
					let count: number;
					if (impact.kind === "settings-dropped") {
						count = yield* settingsWriter.retireWithin(
							pluginId,
							retirements.base.userSettingsSchema,
							manifest.userSettingsSchema,
						);
					} else if (impact.kind === "type-removed") {
						count =
							impact.target.type === "signal"
								? yield* signals.retireSchema({ pluginId, slug: impact.target.slug })
								: yield* retireRows(impact.target, impact);
					} else if (impact.kind === "property-removed") {
						count = yield* retireRows(impact.target, {
							kind: impact.kind,
							property: impact.property,
						});
					} else if (impact.kind === "values-removed") {
						count = yield* retireRows(impact.target, {
							kind: impact.kind,
							property: impact.property,
							definition: yield* propertyOf(impact.target, impact.property),
						});
					} else {
						const { defaultValue } = yield* propertyOf(impact.target, impact.property);
						if (defaultValue === undefined) {
							return yield* Effect.die(`The backfilled property ${impact.property} has no default`);
						}
						count = yield* retireRows(impact.target, {
							kind: impact.kind,
							value: defaultValue,
							property: impact.property,
						});
					}
					if (count > 0) {
						if (impact.kind !== "settings-dropped" && impact.target.type === "event") {
							return yield* protectedHistory;
						}
						retired.push({ count, impact });
					}
				}
				return retired;
			});
			/**
			 * Writes the prepared changes with their validated policies and event batches: the settings
			 * patch, source writes, ensures, entity deletes, retirements, then the rest of each clear and
			 * merge.
			 */
			const writePrepared = Effect.fnUntraced(function* (
				prepared: PreparedChanges,
				transaction: WriteTransaction,
				validated: ValidatedPolicies,
				batches: Effect.Success<ReturnType<typeof eventBatches>>,
			) {
				const { input, writer, command, options } = prepared;
				const accept = acceptRelationshipPolicies(validated.relationships);
				const pluginRevision = writer.script?.authority.pluginRevision ?? null;
				if (
					input.settings !== undefined &&
					pluginRevision !== null &&
					writer.actorUserId !== null
				) {
					yield* settingsWriter.patchWithin(
						{
							values: input.settings,
							userId: writer.actorUserId,
							pluginId: pluginRevision.id,
							accountUserId: writer.actorUserId,
							pluginRevisionId: pluginRevision.revisionId,
						},
						transaction,
					);
				}
				const sources = yield* sourceWrites(
					prepared,
					transaction,
					batches,
					accept,
					validated.entities,
				);
				if (prepared.ensures) {
					yield* entities.writeEnsures(transaction, prepared.ensures, validated.entities);
				}
				const deleted: EntityId[] = [];
				for (const deletes of prepared.deletes) {
					const work = yield* entities.writeDeletes(transaction, deletes, validated.entities);
					deleted.push(...work);
				}
				const ownerPluginId = definitionOwnerPluginId(writer.owner);
				const retired =
					input.retirements && ownerPluginId !== null
						? yield* retire(transaction, ownerPluginId, input.retirements)
						: [];
				const cleared = [];
				for (const clear of prepared.clears) {
					cleared.push(yield* clear.write(transaction, accept));
				}
				const merged = [];
				for (const merge of prepared.merges) {
					merged.push(yield* merge.write(transaction, accept));
				}
				if (sources.entities.length > 0) {
					yield* entities.planEntityBatch(transaction, entityBatch(command));
				}
				const outcomes =
					options.independentEvents === true
						? sortedOutcomes([
								...batches.kept,
								...sources.committed.events.flatMap(({ eventId, itemIdentity }) =>
									prepared.creates.has(itemIdentity)
										? [
												{
													eventId,
													status: "written" as const,
													index: createIndex(prepared, itemIdentity),
												},
											]
										: [],
								),
							])
						: [];
				return {
					merged,
					cleared,
					deleted,
					retired,
					outcomes,
					signals: [],
					entities: sources.entities,
					committed: sources.committed,
					relationships: sources.relationships,
				} satisfies CommitResult;
			});
			const apply = Effect.fnUntraced(function* <A, Refusal = never>(
				input: Changes,
				writer: CommitWriter,
				command: DomainLifecycleCommand,
				receipt: CommitReceipt<CommitResult, A>,
				options: CommitOptions<Refusal>,
				lock: undefined | ((transaction: WriteTransaction) => Effect.Effect<void, DbError>),
			) {
				const { script } = writer;
				const pluginRevision = script?.authority.pluginRevision ?? null;
				const pluginId = pluginRevision?.id ?? null;
				const { precondition } = options;
				const globalEntities = yield* globalEntityUpserts(input, writer);
				const preparation = new WritePreparation();
				const prepared = yield* prepareChanges(preparation, input, writer, command, options);
				// Event group constraints are checked as the write transaction commits, after `writeAll`
				// returns, so a failed check reaches the outcomes the write kept through this reference.
				const writeKept = yield* Ref.make<ReadonlyArray<EventCreateItemOutcome>>([]);
				const scope =
					writer.scopeUserId === null
						? ({ scope: "global" } as const)
						: ({ scope: "user", userId: writer.scopeUserId } as const);
				const globalWrites = Effect.fnUntraced(function* (transaction: WriteTransaction) {
					const saved: Array<CommitResult["entities"][number]> = [];
					const upsertedIds = new Map<string, EntityId>();
					if (globalEntities.length > 0) {
						const items: Array<
							{ readonly itemIdentity: string } & Parameters<
								typeof entities.persistPlannedProviderUpserts
							>[1]["items"][number]
						> = [];
						for (const item of globalEntities) {
							const itemIdentity =
								item.itemIdentity ??
								`global-entity:${upsertKey(item.entitySchemaSlug, item.externalId)}`;
							items.push({
								...scope,
								itemIdentity,
								name: item.name,
								externalId: item.externalId,
								properties: item.properties,
								entitySchema: item.entitySchema,
								providerId: item.provider.providerId,
								updateExisting: item.provider.updateExisting,
								populatedAt:
									item.populatedAt === null
										? null
										: DateTime.toDate(DateTime.makeUnsafe(item.populatedAt)),
								...(item.preservePopulatedAt ? { preservePopulatedAt: true } : {}),
								lifecycle: options.verbatimIdentities?.entities
									? { ...command, itemIdentity }
									: itemCommand(command, itemIdentity),
							});
						}
						const globalUpserts = yield* entities.persistPlannedProviderUpserts(transaction, {
							items,
							batch: { command, identity: ["global-entities"] },
						});
						for (const [index, item] of items.entries()) {
							const result = globalUpserts[index];
							if (!result) {
								return yield* Effect.die("A global entity upsert is missing its result");
							}
							upsertedIds.set(
								upsertedKey(item.entitySchema.slug, item.externalId, item.providerId),
								result.entity.id,
							);
							saved.push({ entity: result.entity, itemIdentity: item.itemIdentity });
						}
					}
					const resolve = (reference: GlobalEntityReference) => {
						if (reference.kind === "existing") {
							return Effect.succeed(reference.entityId);
						}
						const id = upsertedIds.get(upsertedReferenceKey(reference, writer));
						return id === undefined
							? Effect.die("A resolved global relationship endpoint has no upserted entity")
							: Effect.succeed(id);
					};
					const groups = yield* Effect.forEach(input.globalRelationships ?? [], (group) =>
						Effect.gen(function* () {
							return {
								...(group.paging ? { paging: group.paging } : {}),
								...(group.preserveExisting ? { preserveExisting: true } : {}),
								relationshipSchema: relationshipSchemaOf(writer, group),
								relationships: yield* Effect.forEach(group.relationships, (relationship) =>
									Effect.gen(function* () {
										return {
											properties: relationship.properties,
											sourceEntityId: yield* resolve(relationship.source),
											targetEntityId: yield* resolve(relationship.target),
										};
									}),
								),
								selector:
									group.selector.type === "self"
										? {
												type: "self" as const,
												entitySchema: entitySchemaOf(writer, group.selector),
											}
										: {
												type: "anchored" as const,
												direction: group.selector.direction,
												anchorEntityId: yield* resolve(group.selector.anchor),
											},
							};
						}),
					);
					if (groups.length > 0) {
						yield* relationships.persistPlannedReconciliation(transaction, groups, command, scope);
					}
					return saved;
				});
				const writeAll = Effect.fnUntraced(function* (
					transaction: WriteTransaction,
					validated: ValidatedPolicies,
				) {
					const batches = yield* eventBatches(prepared, validated);
					if (command.causation.importRunId && options.independentEvents && writer.scopeUserId) {
						const outcomes = yield* filterRepeatedImports(
							session,
							writer.scopeUserId,
							batches.groups.flatMap((g) =>
								g.group.main ? g.batches.flatMap((batch) => batch.prepared.items) : [],
							),
						);
						if (outcomes.size) {
							for (const [itemIdentity, reason] of outcomes) {
								batches.kept.push({
									reason,
									status: "skipped_by_policy",
									index: createIndex(prepared, itemIdentity),
								});
							}
							for (const group of batches.groups) {
								if (group.group.main) {
									group.batches = group.batches.flatMap((batch) => {
										const items = batch.prepared.items.filter(
											(item) => !outcomes.has(item.change.itemIdentity),
										);
										return items.length
											? [{ ...batch, prepared: { ...batch.prepared, items } }]
											: [];
									});
								}
							}
						}
					}
					yield* Ref.set(writeKept, batches.kept);
					const written = yield* writePrepared(prepared, transaction, validated, batches);
					const global = yield* globalWrites(transaction);
					if (input.population) {
						yield* entities.persistPopulation(
							transaction,
							{
								claims: input.population.claims ?? [],
								relatedPopulated: input.population.relatedPopulated ?? [],
							},
							command,
							writer.scopeUserId,
						);
					}
					for (const [index, trigger] of (input.triggers ?? []).entries()) {
						yield* writeChecks.check(command, writer.owner, writer.scopeUserId, transaction);
						yield* planner.planChange(
							{
								trigger: yield* lifecycleTrigger(
									itemCommand(command, `trigger:${index}`),
									trigger.scopeUserId,
									trigger.change,
								),
							},
							transaction,
						);
					}
					const planned: Array<CommitResult["signals"][number]> = [];
					for (const signal of input.signals ?? []) {
						const itemIdentity = `signal:${signal.discriminator}`;
						const plan = yield* signals.planSignal(
							{
								properties: signal.properties,
								command: itemCommand(command, itemIdentity),
								reference: { owner: writer.owner, slug: SignalSchemaSlug.make(signal.schemaSlug) },
								principal:
									writer.actorUserId === null
										? { kind: "system" }
										: { kind: "user", userId: writer.actorUserId },
								...(signal.subjectEntityId === undefined
									? {}
									: { subjectEntityId: signal.subjectEntityId }),
							},
							transaction,
						);
						planned.push({ plan, itemIdentity });
					}
					if (script) {
						for (const notice of script.authority.notifications) {
							yield* notifications.admitMessageWithin(notice, transaction);
						}
					}
					if (input.folds && pluginId !== null) {
						yield* folds.request(
							{
								pluginId,
								entityIds: input.folds.entityIds,
								userId: input.folds.scope === "user" ? writer.scopeUserId : null,
							},
							transaction,
						);
					}
					const requested = input.populationRequests ?? [];
					if (requested.length > 0 && pluginId !== null && writer.scopeUserId !== null) {
						yield* jobs
							.enqueue(PopulationRequestJob, {
								pluginId,
								entityIds: requested,
								userId: writer.scopeUserId,
							})
							.pipe(Effect.catchTag("SchemaError", Effect.die));
					}
					const result: CommitResult = {
						...written,
						signals: planned,
						entities: [...written.entities, ...global],
					};
					if (precondition && wroteAnything(result)) {
						yield* precondition.written(result).pipe(
							Effect.catchIf(
								(error): error is Refusal => !(error instanceof DbError),
								(refused) => Effect.fail(new WrittenRefusal(refused)),
							),
						);
					}
					return { value: yield* receipt.record(result) };
				});
				const settled = (value: A) => ({ value });
				const unchecked = (writes: WriteTransaction) =>
					Effect.map(settledByReceipt(receipt, writes, precondition), (stopped) =>
						stopped === null || "refused" in stopped ? stopped : settled(stopped.value),
					);
				const transaction = <X, E, R>(
					work: (transaction: WriteTransaction) => Effect.Effect<X, E, R>,
				) =>
					eventMutations.transaction(
						work,
						command.causation.lane === "background" || options.queueFolds ? "queue" : "eager",
						preparation,
					);
				// Every catalog read and write check of a commit transaction follows its catalog lock, so they
				// share one current reading of the user's plugins.
				const lockCatalog = Effect.fnUntraced(function* (writes: WriteTransaction) {
					if (
						input.settings !== undefined &&
						pluginRevision !== null &&
						writer.actorUserId !== null
					) {
						yield* settingsWriter.lockForPatch(writer.actorUserId, writes);
					}
					if (lock) {
						yield* lock(writes);
					}
					yield* planner.lockCatalog([writer.scopeUserId], writes);
				});
				const commitInTransactions = Effect.gen(function* () {
					const started = yield* transaction((writes) =>
						Effect.gen(function* () {
							yield* lockCatalog(writes);
							const stopped = yield* unchecked(writes);
							if (stopped !== null) {
								return { committed: stopped, kind: "committed" as const };
							}
							const planned = yield* planPolicies(prepared, writes);
							if (
								unmatchedPolicies([
									...planned.events.flatMap(({ chunks }) => chunks),
									...planned.relationships,
									...planned.entities,
								])
							) {
								return {
									kind: "committed" as const,
									committed: yield* writeAll(writes, yield* validatePolicies(prepared, planned)),
								};
							}
							return { planned, kind: "policies" as const };
						}),
					).pipe(Effect.catchTags({ LifecyclePersistenceError: Effect.die }));
					if (started.kind === "committed") {
						return started.committed;
					}
					const validated = yield* validatePolicies(prepared, started.planned);
					return yield* transaction((writes) =>
						Effect.gen(function* () {
							yield* lockCatalog(writes);
							const stopped = yield* unchecked(writes);
							if (stopped !== null) {
								return stopped;
							}
							return yield* writeAll(writes, validated);
						}),
					).pipe(Effect.catchTags({ LifecyclePersistenceError: Effect.die }));
				});
				const committed = yield* commitInTransactions.pipe(
					Effect.catchTag("EventBadRequest", (error) =>
						Effect.flatMap(Ref.get(writeKept), (kept) =>
							Effect.fail(
								options.independentEvents === true
									? new EventCreateRejected({ kept, reason: commitRejection(error) })
									: error,
							),
						),
					),
					Effect.catchTags({
						WrittenRefusal: (error) => Effect.succeed({ refused: error.refused }),
						EventCreateRejected: (rejection) =>
							session.transaction(
								Effect.gen(function* () {
									const stored = yield* receipt.load;
									return settled(
										stored ??
											(yield* receipt.record({
												...emptyCommitResult,
												outcomes: rejectedOutcomes(rejection, prepared.creates.size),
											})),
									);
								}),
							),
					}),
				);
				if ("refused" in committed) {
					return committed;
				}
				return { value: committed.value };
			});
			// A field `expected` covers part of an event; a concurrent change outside it leaves the caller's intent valid.
			const retryWhileExpectedHolds = <A, E, R>(
				input: Changes,
				userId: UserId,
				work: Effect.Effect<A, E, R>,
			) =>
				Effect.retry(work, {
					times: 2,
					while: (error) => {
						if (!(error instanceof EventStale)) {
							return Effect.succeed(false);
						}
						const { eventId } = error.reason;
						const expected = expectedFields(input, eventId);
						if (!expected) {
							return Effect.succeed(false);
						}
						return eventRows
							.getEventSnapshot({ userId, eventId })
							.pipe(
								Effect.map(
									(current) =>
										current !== null && matchesExpectedFields(current.snapshot, expected),
								),
							);
					},
				});
			/**
			 * The writer the commit writes as. A script's authority, declared schemas and foreign references
			 * are checked first.
			 */
			const resolveWriter = Effect.fnUntraced(function* (input: Changes, writer: ChangesWriter) {
				if (writer.kind === "kernel") {
					return {
						script: null,
						providerId: null,
						actorUserId: writer.actorUserId,
						scopeUserId: writer.scopeUserId,
						owner: writer.owner ?? kernelOwner,
					} satisfies CommitWriter;
				}
				const { principal } = writer;
				const authorized = authorizeChangeSet(input, principal);
				if (Result.isFailure(authorized)) {
					return yield* authorized.failure;
				}
				const authority = authorized.success;
				const { actorUserId, pluginRevision } = authority;
				if (pluginRevision) {
					const scope = yield* scripts.getSchemaScope(pluginRevision.revisionId);
					const undeclared = undeclaredSchema(input, scope);
					if (undeclared !== undefined) {
						return yield* undeclaredRejected(undeclared);
					}
					if (actorUserId !== null) {
						yield* rejectForeignReferences(input, actorUserId, pluginRevision.id, scope);
					}
				}
				return {
					actorUserId,
					scopeUserId: actorUserId,
					providerId: principal.providerId,
					script: { principal, authority },
					owner: definitionOwner(pluginRevision?.id ?? null),
				} satisfies CommitWriter;
			});
			/**
			 * Validates a script's changes as its commit would before writing: the writer's authority, the
			 * global upserts, preparation, and every matched policy, failing on an item a policy refused as
			 * the write would. It writes nothing, records no receipt, and requests no folds; a
			 * `ChangeSetRejected` becomes the summary's rejection.
			 */
			const validate = Effect.fn("ChangeSets.validate")(
				function* (
					input: ChangeSet,
					command: DomainLifecycleCommand,
					principal: ScriptExecutionPrincipal,
				) {
					if (isEmpty(input)) {
						return { counts: [], status: "valid" } satisfies ChangeSetSummary;
					}
					const scriptWriter: ChangesWriter = { principal, kind: "script" };
					const writer = yield* resolveWriter(input, scriptWriter);
					yield* globalEntityUpserts(input, writer);
					const preparation = new WritePreparation();
					const prepared = yield* prepareChanges(
						preparation,
						input,
						writer,
						{ ...command, writeContext: principal },
						{ writer: scriptWriter },
					);
					const planned = yield* session.transaction(
						Effect.suspend(() => {
							const writes = new WriteTransaction(preparation);
							return Effect.andThen(
								planner.lockCatalog([writer.scopeUserId], writes),
								planPolicies(prepared, writes),
							);
						}),
					);
					const validated = yield* validatePolicies(prepared, planned);
					const refusal = [
						...validated.entityPolicies,
						...validated.relationships,
						...validated.events.flatMap(({ chunks }) => chunks),
					]
						.flatMap(({ decisions }) => decisions.items)
						.map(policyFailureReason)
						.find((reason) => reason !== null);
					if (refusal) {
						return yield* new PolicyRejected({ reason: refusal });
					}
					const own = new Set((input.events?.changes ?? []).map((change) => change.itemIdentity));
					const pluginRevision = writer.script?.authority.pluginRevision ?? null;
					return changeSetSummary(
						input,
						planned.events.flatMap(({ group, prepared: events }) =>
							group.main
								? events.items.flatMap(({ draft, change }) =>
										own.has(change.itemIdentity) ? [{ draft, kind: change.kind }] : [],
									)
								: [],
						),
						pluginRevision === null
							? emptySummaryNames
							: yield* catalog.revision(pluginRevision.revisionId),
					);
				},
				Effect.catchTags({ ...commitConflicts, EventCreateRejected: Effect.die }),
				Effect.catchTag("ChangeSetRejected", ({ part, message }) =>
					Effect.succeed({ part, message, status: "rejected" } satisfies ChangeSetSummary),
				),
			);
			/**
			 * Commits changes once against the receipt's durable state, as `options.writer`. A durable
			 * receipt's recorded result or a failed precondition ends the commit before preparation, and
			 * again inside the transaction, where no write precedes it. A dry run's script writer commits
			 * nothing, a script writer's changes carry no kernel-only part, and a kernel writer's no part
			 * only a script principal resolves.
			 */
			const commitWith = Effect.fn("ChangeSets.commit")(function* <A, E>(
				input: Changes,
				command: DomainLifecycleCommand,
				options: CommitOptions<E>,
				receipt: CommitReceipt<CommitResult, A>,
				durable: boolean,
				lock: undefined | ((transaction: WriteTransaction) => Effect.Effect<void, DbError>),
			): Effect.fn.Return<A, E | ChangeSetError> {
				const { precondition } = options;
				if (options.writer.kind === "script" && isDryRunSubject(options.writer.principal.subject)) {
					return yield* new ChangeSetRejected({
						part: "writer",
						message: "A dry run never commits its changes",
					});
				}
				if (options.writer.kind === "script" && !isScriptChangeSet(input)) {
					return yield* new ChangeSetRejected({
						part: "changes",
						message: "Kernel-only changes require a kernel writer",
					});
				}
				if (options.writer.kind === "kernel") {
					if (options.writer.actorUserId !== options.writer.scopeUserId) {
						return yield* new ChangeSetRejected({
							part: "writer",
							message: "A writer writes only in its actor's scope",
						});
					}
					const scriptPart = scriptOnlyPart(input);
					if (scriptPart !== undefined) {
						return yield* new ChangeSetRejected({
							part: scriptPart,
							message: `${scriptPart} requires a script writer`,
						});
					}
					if (
						input.retirements !== undefined &&
						definitionOwnerPluginId(options.writer.owner ?? kernelOwner) === null
					) {
						return yield* new ChangeSetRejected({
							part: "retirements",
							message: "Retirements require a plugin owner",
						});
					}
					const userPart = options.writer.scopeUserId === null ? userOnlyPart(input) : undefined;
					if (userPart !== undefined) {
						return yield* new ChangeSetRejected({
							part: userPart,
							message: `${userPart} requires a user`,
						});
					}
				}
				const unconditional = precondition === undefined && lock === undefined;
				if (unconditional && isEmpty(input)) {
					return durable
						? yield* session.transaction(
								Effect.gen(function* () {
									return (yield* receipt.load) ?? (yield* receipt.record(emptyCommitResult));
								}),
							)
						: yield* receipt.record(emptyCommitResult);
				}
				if (durable) {
					const stopped = yield* unconditional && receipt.peek
						? Effect.map(receipt.peek, (value) => (value === null ? null : { value }))
						: session.transaction(
								Effect.suspend(() => {
									const writes = new WriteTransaction();
									return Effect.andThen(
										lock?.(writes) ?? Effect.void,
										settledByReceipt(receipt, writes, precondition),
									);
								}),
							);
					if (stopped !== null) {
						return yield* settledOutcome(stopped);
					}
				}
				const writer = yield* resolveWriter(input, options.writer);
				const written = apply(
					input,
					writer,
					writer.script ? { ...command, writeContext: writer.script.principal } : command,
					receipt,
					options,
					lock,
				);
				return yield* settledOutcome(
					yield* rematchOnce(
						writer.script || writer.scopeUserId === null
							? written
							: retryWhileExpectedHolds(input, writer.scopeUserId, written),
					).pipe(Effect.catchTags(commitConflicts)),
				);
			});
			/**
			 * Commits changes as `options.writer`, answering the `receipt`'s value, the
			 * `CreateEventsResponse` an `idempotency` key holds, an `importItem`'s result, or the commit's.
			 */
			function commit<E = never>(
				changes: Changes,
				command: DomainLifecycleCommand,
				options: CommitOptions<E> & {
					readonly independentEvents: true;
					readonly idempotency: { readonly key: string; readonly kind: IdempotencyKind };
				},
			): Effect.Effect<CreateEventsResponse, E | ChangeSetError>;
			function commit<E = never>(
				changes: Changes,
				command: DomainLifecycleCommand,
				options: CommitOptions<E> & { readonly importItem: ImportItemCommit },
			): Effect.Effect<ImportItemCommitted, E | ChangeSetError>;
			function commit<A, E = never>(
				changes: Changes,
				command: DomainLifecycleCommand,
				options: CommitOptions<E> & { readonly receipt: CommitReceipt<CommitResult, A> },
			): Effect.Effect<A, E | ChangeSetError>;
			function commit<E = never>(
				changes: Changes,
				command: DomainLifecycleCommand,
				options: CommitOptions<E>,
			): Effect.Effect<CommitResult, E | ChangeSetError>;
			function commit<E>(
				changes: Changes,
				command: DomainLifecycleCommand,
				options: CommitOptions<E> & ReceiptOptions<unknown>,
			): Effect.Effect<unknown, E | ChangeSetError> {
				const { receipt, importItem, idempotency, precondition } = options;
				if (receipt) {
					return commitWith(changes, command, options, receipt, true, precondition?.lock);
				}
				if (importItem) {
					return Effect.flatMap(
						keyedIdentity(changes, options.writer, command.itemIdentity, "import-item"),
						(identity) => {
							const keyed = keyedReceipt(keys, identity, ImportItemCommitted, importItemCommitted);
							return commitWith(
								changes,
								command,
								options,
								{
									...keyed,
									record: (result) => Effect.tap(keyed.record(result), importItem.recorded),
								},
								true,
								(transaction) =>
									Effect.andThen(
										importItem.lock(transaction),
										precondition?.lock?.(transaction) ?? Effect.void,
									),
							);
						},
					);
				}
				if (idempotency) {
					return Effect.flatMap(
						keyedIdentity(changes, options.writer, idempotency.key, idempotency.kind),
						(identity) =>
							commitWith(
								changes,
								command,
								options,
								keyedReceipt(keys, identity, CreateEventsResponse, (result: CommitResult) =>
									toCreateEventsResponse(result.outcomes),
								),
								true,
								precondition?.lock,
							),
					);
				}
				return commitWith(
					changes,
					command,
					options,
					unrecorded(Function.identity<CommitResult>),
					false,
					precondition?.lock,
				);
			}
			return { commit, validate };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(DefinitionCatalog.layer),
	);
}
