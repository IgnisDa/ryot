import type { DbError } from "@ryot-app/contract/errors";
import type { ChangeSet } from "@ryot-app/contract/modules/changes/change-set";
import type { ListedEntity } from "@ryot-app/contract/modules/entities/schemas";
import type { EventUpdate } from "@ryot-app/contract/modules/events/mutations";
import type {
	CreateEventItem,
	CreateEventsResponse,
	EventWritePrecondition,
} from "@ryot-app/contract/modules/events/schemas";
import {
	type DefinitionOwner,
	definitionOwner,
} from "@ryot-app/contract/modules/plugins/references";
import type { EntityId, EventId, UserId } from "@ryot-app/contract/schema/brands";
import { Effect, Layer } from "effect";

import { SignalEmissionService } from "#modules/automations/signal-service";
import { AutomationTriggerRepository } from "#modules/automations/trigger-repository";
import { FoldMarks } from "#modules/derived-values/marks";
import { Folds } from "#modules/derived-values/service";
import { unfoldedFolds } from "#modules/derived-values/test-support";
import { EntitiesService } from "#modules/entities/service";
import { EntityUserDataGraphRepository } from "#modules/entities/user-data/graph-repository";
import { EntityUserDataService } from "#modules/entities/user-data/service";
import type { DomainLifecycleCommand } from "#modules/entities/write-context";
import { EventMutations } from "#modules/events/mutations";
import type { CommitReceipt } from "#modules/mutations/idempotency";
import { NotificationAdmissions } from "#modules/notifications/admission";
import { NotificationDeliveryRepository } from "#modules/notifications/delivery-repository";
import { NotificationsRepository } from "#modules/notifications/repository";
import { NotificationsService } from "#modules/notifications/service";
import { NotificationSourcePolicy } from "#modules/notifications/source-policy";
import { PluginUserSettingsWriter } from "#modules/plugins/preferences/user-settings-writer";
import { RelationshipsService } from "#modules/relationships/service";
import type { ScriptExecutionPrincipal } from "#modules/scripts/authorization/principal";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { JobQueue } from "#platform/jobs/queue";

import {
	type Changes,
	type ChangesWriter,
	type EventChange,
	eventChanges,
	eventCreateChanges,
} from "./changes";
import { toCreateEventsResponse } from "./outcomes";
import {
	type CommitResult,
	emptyCommitResult,
	type ImportItemCommitted,
	importItemCommitted,
} from "./receipts";
import {
	type ChangeSetError,
	ChangeSets,
	type CommitOptions,
	type IdempotencyKind,
	type ImportItemCommit,
} from "./service";

export type RecordedCommit = {
	readonly changes: Changes;
	readonly command: DomainLifecycleCommand;
	readonly options: CommitOptions<unknown>;
};

/**
 * A `commit` that answers each commit with the result `answer` gives it, as the commit's receipt,
 * idempotency key or import item records it. A receipt's recorded value ends the commit before
 * `answer`; `inTransaction` runs the receipt's reads and writes, and `committed` runs once the
 * result is recorded.
 */
export const fakeCommit = (
	answer: (commit: RecordedCommit) => Effect.Effect<CommitResult, ChangeSetError>,
	{
		committed = () => Effect.void,
		inTransaction = (effect) => effect,
	}: {
		readonly committed?: (result: CommitResult) => Effect.Effect<void>;
		readonly inTransaction?: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E | DbError>;
	} = {},
) => {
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
	function commit(
		changes: Changes,
		command: DomainLifecycleCommand,
		options: CommitOptions<unknown> & {
			readonly idempotency?: unknown;
			readonly importItem?: ImportItemCommit;
			readonly receipt?: CommitReceipt<CommitResult, unknown>;
		},
	): Effect.Effect<unknown, unknown> {
		const { receipt } = options;
		if (receipt) {
			return Effect.gen(function* () {
				const stored = yield* inTransaction(receipt.load);
				if (stored !== null) {
					return stored;
				}
				const result = yield* answer({ changes, command, options });
				return yield* Effect.tap(inTransaction(receipt.record(result)), () => committed(result));
			});
		}
		return Effect.flatMap(
			answer({ changes, command, options }),
			(result): Effect.Effect<unknown, DbError> => {
				if (options.importItem) {
					const recorded = importItemCommitted(result);
					return Effect.andThen(options.importItem.recorded(recorded), committed(result)).pipe(
						Effect.as(recorded),
					);
				}
				return Effect.as(
					committed(result),
					options.idempotency ? toCreateEventsResponse(result.outcomes) : result,
				);
			},
		);
	}
	return commit;
};

/**
 * `ChangeSets` whose `commit` hands each commit to `record` and answers the result it returns, the
 * empty result when it returns none.
 */
export const recordingChangeSets = (
	record: (commit: RecordedCommit) => Effect.Effect<undefined | CommitResult>,
) =>
	Layer.mock(ChangeSets)({
		commit: fakeCommit((commit) =>
			Effect.map(record(commit), (result) => result ?? emptyCommitResult),
		),
	});

/** `ChangeSets` over the caller's database layer; the source policy admits or refuses every notification. */
export const changeSetsLayerWithNotificationSources = (authorized: boolean) =>
	ChangeSets.layer.pipe(
		Layer.provideMerge(
			Layer.mergeAll(
				EntityUserDataService.layer.pipe(Layer.provideMerge(EntityUserDataGraphRepository.layer)),
				SignalEmissionService.layer.pipe(Layer.provideMerge(AutomationTriggerRepository.layer)),
				NotificationsService.layer.pipe(
					Layer.provideMerge(NotificationAdmissions.layer),
					Layer.provideMerge(
						Layer.mergeAll(
							NotificationsRepository.layer,
							NotificationDeliveryRepository.layer,
							Layer.succeed(NotificationSourcePolicy, {
								authorize: () => Effect.succeed(authorized),
							}),
						),
					),
				),
				FoldMarks.layer,
				SandboxRepository.layer,
			),
		),
		Layer.provideMerge(JobQueue.layer),
	);

export const changeSetsTestLayer = changeSetsLayerWithNotificationSources(true);

const partialChangeSets = (
	present: {
		readonly entities?: Layer.Layer<EntitiesService>;
		readonly signals?: Layer.Layer<SignalEmissionService>;
		readonly userData?: Layer.Layer<EntityUserDataService>;
	},
	folds: Folds["Service"],
) =>
	Layer.build(
		Layer.mergeAll(
			present.userData ?? Layer.mock(EntityUserDataService)({}),
			present.entities ?? Layer.mock(EntitiesService)({}),
			Layer.mock(RelationshipsService)({}),
			Layer.mock(PluginUserSettingsWriter)({}),
			present.signals ?? Layer.mock(SignalEmissionService)({}),
			Layer.mock(NotificationsService)({}),
			Layer.mock(FoldMarks)({}),
			Layer.mock(SandboxRepository)({}),
		),
	).pipe(
		Effect.flatMap((absent) =>
			ChangeSets.make.pipe(
				Effect.provideServiceEffect(
					EventMutations,
					EventMutations.make.pipe(Effect.provideService(Folds, folds)),
				),
				Effect.provideContext(absent),
			),
		),
		Effect.scoped,
	);

export const eventChangeSets = (folds: Folds["Service"] = unfoldedFolds) =>
	partialChangeSets({}, folds);

export const entityChangeSets = (folds: Folds["Service"] = unfoldedFolds) =>
	Effect.flatMap(EntitiesService, (entities) =>
		partialChangeSets({ entities: Layer.succeed(EntitiesService, entities) }, folds),
	);

export const userDataChangeSets = (folds: Folds["Service"] = unfoldedFolds) =>
	Effect.gen(function* () {
		const userData = yield* EntityUserDataService;
		const signals = yield* SignalEmissionService;
		return yield* partialChangeSets(
			{
				signals: Layer.succeed(SignalEmissionService, signals),
				userData: Layer.succeed(EntityUserDataService, userData),
			},
			folds,
		);
	});

/**
 * Independent event creates of existing entities, answered like the HTTP create endpoint. Given
 * identities are kept verbatim.
 */
export const createEvents = (input: {
	readonly userId: UserId;
	readonly command: DomainLifecycleCommand;
	readonly itemIdentities?: ReadonlyArray<string>;
	readonly payload: ReadonlyArray<CreateEventItem>;
}) =>
	Effect.flatMap(ChangeSets, (changes) =>
		changes.commit(eventCreateChanges(input.payload, input.itemIdentities), input.command, {
			independentEvents: true,
			writer: kernelWriter(input.userId),
			...(input.itemIdentities === undefined ? {} : { verbatimIdentities: { events: true } }),
		}),
	).pipe(Effect.map((result) => toCreateEventsResponse(result.outcomes)));

/** The command of a script writer, carrying its principal. */
export type ScriptCommand = DomainLifecycleCommand & {
	readonly writeContext: ScriptExecutionPrincipal;
};

/** Commits a script's change set under its command's principal, answering what it committed. */
export const commitScriptChanges = (changes: undefined | ChangeSet, command: ScriptCommand) =>
	Effect.flatMap(ChangeSets, (sets) =>
		sets.commit(changes ?? {}, command, {
			writer: { kind: "script", principal: command.writeContext },
		}),
	).pipe(Effect.map((result) => result.committed));

/** A kernel writer in `userId`'s scope naming `owner`'s schemas, the kernel's without one. */
export const kernelWriter = (userId: null | UserId, owner?: DefinitionOwner): ChangesWriter =>
	owner === undefined ? { userId, kind: "kernel" } : { owner, userId, kind: "kernel" };

/** The kernel writer of `entity`'s plugin in `userId`'s scope. */
export const entityWriter = (
	userId: null | UserId,
	entity: Pick<ListedEntity, "entitySchemaPluginId">,
) => kernelWriter(userId, definitionOwner(entity.entitySchemaPluginId));

export const entityUpdate = (entity: ListedEntity, name: string, properties: unknown) => ({
	name,
	properties,
	entitySchemaSlug: entity.entitySchemaSlug,
	target: {
		entityId: entity.id,
		kind: "update" as const,
		expected: { name: entity.name, updatedAt: entity.updatedAt, properties: entity.properties },
	},
});

export const eventUpdate = (item: EventUpdate["item"]): EventChange => ({
	item,
	kind: "update",
	itemIdentity: `event:${item.eventId}`,
});

export const eventDelete = (eventId: EventId, expected?: EventWritePrecondition): EventChange => ({
	eventId,
	kind: "delete",
	itemIdentity: `event:${eventId}`,
	...(expected === undefined ? {} : { expected }),
});

export const commitEventChanges = (
	userId: UserId,
	command: DomainLifecycleCommand,
	changes: ReadonlyArray<EventChange>,
) =>
	Effect.flatMap(ChangeSets, (sets) =>
		sets.commit(eventChanges(changes), command, { writer: kernelWriter(userId) }),
	).pipe(Effect.map((result) => result.committed.events.map((event) => event.eventId)));

export const eventMove = (input: {
	readonly eventId: EventId;
	readonly mergeFrom: EntityId;
	readonly mergeInto: EntityId;
	readonly properties?: Readonly<Record<string, unknown>>;
	readonly references?: ReadonlyArray<{ readonly from: EntityId; readonly into: EntityId }>;
}): EventChange => ({ ...input, kind: "move", itemIdentity: `event:${input.eventId}` });

export const clearUserData = (
	userId: UserId,
	entityId: EntityId,
	command: Omit<DomainLifecycleCommand, "writeContext">,
) =>
	Effect.flatMap(ChangeSets, (sets) =>
		sets.commit(
			{ entities: { clears: [{ entityId, entitySchemaSlug: null }] } },
			{ ...command, writeContext: null },
			{ writer: kernelWriter(userId) },
		),
	).pipe(Effect.map((result) => result.cleared[0]));

export const mergeUserData = (
	userId: UserId,
	merge: { readonly mergeFrom: EntityId; readonly mergeInto: EntityId },
	command: Omit<DomainLifecycleCommand, "writeContext">,
) =>
	Effect.flatMap(ChangeSets, (sets) =>
		sets.commit(
			{ entities: { merges: [{ ...merge, entitySchemaSlug: null }] } },
			{ ...command, writeContext: null },
			{ writer: kernelWriter(userId) },
		),
	).pipe(Effect.map((result) => result.merged[0]));
