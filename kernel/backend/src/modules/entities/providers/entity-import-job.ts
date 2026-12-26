import { unknownToMessage } from "@ryot-io/contract/errors";
import { ListedEntity } from "@ryot-io/contract/modules/entities/schemas";
import type { EventSchemaSlug } from "@ryot-io/contract/schema/brands";
import { and, eq } from "drizzle-orm";
import { Cause, Clock, Duration, Effect, type Exit, Option, Schema } from "effect";

import { childLifecycleCommand } from "#modules/automations/lifecycle/command";
import { eventCreateChanges, kernelWriter } from "#modules/changes/changes";
import { ChangeSets } from "#modules/changes/service";
import { makeAccountAdmission } from "#modules/mutations/account-admission";
import { registerSandboxJobHandler } from "#modules/scripts/executions/calls";
import { ScriptExecutionService } from "#modules/scripts/executions/service";
import { DatabaseSession } from "#platform/db/session";
import { LANE_PRIORITY, makeJobKind } from "#platform/jobs/queue";
import type { JobContext } from "#platform/jobs/worker";
import {
	type ProviderImportPhase,
	recordProviderImportBodyOutcome,
	recordProviderImportBodySettled,
	recordProviderImportBodyStarted,
	recordProviderImportPhaseAttempt,
} from "#platform/observability/runtime-metrics";
import { TransientValues } from "#platform/transient-values";
import { awaitJob } from "#platform/workflow/await-job";
import { WorkflowExecutionNotifications } from "#platform/workflow/execution-notifications";
import { makeActivity } from "#platform/workflow/scope";
import { job } from "#schema/tables/jobs";

import { EntityImportWorkflowOperations } from "./operations-workflow";
import { awaitPopulationRequest } from "./population-await";
import { ProviderEntityImportWorkflowPayload } from "./schemas";

const EntityImportStage = Schema.Literals([
	"population",
	"provider-import-automation",
	"entry-event",
]);

class EntityImportError extends Schema.TaggedError<
	EntityImportError,
	{ readonly brand: unique symbol }
>()("EntityImportError", { message: Schema.String, stage: EntityImportStage }) {}

export const EntityImportJob = makeJobKind("entity-import", {
	maxAttempts: 3,
	backoff: Duration.seconds(5),
	payload: ProviderEntityImportWorkflowPayload,
});

/** Who a settled import tells: long polls listen under this name. */
export const entityImportIdentity = (executionId: string) => ({
	executionId,
	workflowName: EntityImportJob.name,
});

const EntityImportOutcome = Schema.Union([
	Schema.TaggedStruct("completed", { entity: ListedEntity }),
	Schema.TaggedStruct("failed", { message: Schema.String, stage: EntityImportStage }),
	Schema.TaggedStruct("cancelled", {}),
]);
type EntityImportOutcome = typeof EntityImportOutcome.Type;

const OutcomeJson = Schema.fromJsonString(Schema.toCodecJson(EntityImportOutcome));
const outcomeKey = (executionId: string) => `entity-import-outcome/${executionId}`;
const OUTCOME_TTL = Duration.days(7);

/**
 * Stores what a person or a waiting workflow reads once the job row has gone. The first outcome stands, so an
 * attempt that runs again after storing one cannot replace it.
 */
export const storeEntityImportOutcome = Effect.fnUntraced(function* (
	executionId: string,
	outcome: EntityImportOutcome,
) {
	const encoded = yield* Schema.encodeEffect(OutcomeJson)(outcome).pipe(Effect.orDie);
	yield* (yield* TransientValues).setIfAbsent(outcomeKey(executionId), encoded, OUTCOME_TTL);
});

type EntityImportState = EntityImportOutcome | { readonly _tag: "queued" | "running" };

const storedEntityImportOutcome = Effect.fnUntraced(function* <Missing extends EntityImportState>(
	executionId: string,
	missing: Missing,
) {
	const stored = yield* (yield* TransientValues).get(outcomeKey(executionId));
	return stored === null
		? missing
		: yield* Schema.decodeEffect(OutcomeJson)(stored).pipe(Effect.orDie);
});

const CANCELLED = { _tag: "cancelled" } satisfies EntityImportOutcome;

/**
 * An import's state. The job row goes only after its outcome is stored, so reading the row first never
 * mistakes a finished import for a cancelled one. Waiters are notified between the two, so a stored
 * outcome counts while the row is still there. An import with neither lost its job with its account.
 */
export const readEntityImport = Effect.fn("readEntityImport")(function* (executionId: string) {
	const session = yield* DatabaseSession;
	const [row] = yield* session.run((db) =>
		db
			.select({ error: job.error, status: job.status })
			.from(job)
			.where(and(eq(job.id, executionId), eq(job.kind, EntityImportJob.name))),
	);
	if (row?.status === "failed") {
		return {
			_tag: "failed",
			stage: "population",
			message: row.error ?? "Entity import failed",
		} satisfies EntityImportState;
	}
	return yield* storedEntityImportOutcome(executionId, row ? { _tag: row.status } : CANCELLED);
});

const attemptOutcome = (exit: Exit.Exit<unknown, unknown>) => {
	if (exit._tag === "Success") {
		return "success";
	}
	return Cause.hasInterruptsOnly(exit.cause) ? "interrupted" : "failure";
};

const measureImportPhase = <A, R>(
	phase: ProviderImportPhase,
	effect: Effect.Effect<A, EntityImportError, R>,
) =>
	Effect.flatMap(Clock.currentTimeMillis, (startedAtMs) =>
		Effect.onExit(effect, (exit) =>
			Effect.flatMap(Clock.currentTimeMillis, (finishedAtMs) =>
				recordProviderImportPhaseAttempt({
					phase,
					startedAtMs,
					finishedAtMs,
					outcome: attemptOutcome(exit),
				}),
			),
		),
	);

const entryEventFailure = (message: string) =>
	new EntityImportError({ message, stage: "entry-event" });

// A retried attempt replays the entry event's recorded result instead of creating it again.
const recordEntryEvent = Effect.fnUntraced(function* (
	payload: ProviderEntityImportWorkflowPayload,
	entityId: ListedEntity["id"],
	eventSchemaSlug: EventSchemaSlug,
	context: JobContext,
) {
	const result = yield* (yield* ChangeSets)
		.commit(
			eventCreateChanges([{ entityId, properties: {}, eventSchemaSlug }]),
			{ ...childLifecycleCommand(payload.command, "entry-event"), writeContext: null },
			{
				independentEvents: true,
				writer: kernelWriter(payload.entityScope.userId),
				idempotency: { key: context.id, kind: "event-creates" },
			},
		)
		.pipe(Effect.mapError((error) => entryEventFailure(unknownToMessage(error))));
	if (result.failure !== null) {
		return yield* entryEventFailure(result.failure.reason.code);
	}
	return yield* Effect.void;
});

const awaitPopulation = (payload: ProviderEntityImportWorkflowPayload) =>
	awaitPopulationRequest({
		level: "base",
		mode: "ensure",
		command: payload.command,
		pluginId: payload.pluginId,
		providerId: payload.providerId,
		externalId: payload.externalId,
		entityScope: payload.entityScope,
		entitySchemaSlug: payload.entitySchemaSlug,
		executionId: `${payload.executionId}-provider-population`,
	});

const runImportPhases = Effect.fnUntraced(function* (
	payload: ProviderEntityImportWorkflowPayload,
	context: JobContext,
) {
	const entity = yield* measureImportPhase(
		"population",
		awaitPopulation(payload).pipe(
			Effect.mapError(
				(error) => new EntityImportError({ stage: "population", message: error.message }),
			),
		),
	);
	yield* measureImportPhase(
		"provider-import-automation",
		Effect.flatMap(EntityImportWorkflowOperations, (operations) =>
			operations.completeProviderEntityImport(payload, entity),
		).pipe(
			Effect.mapError(
				(error) =>
					new EntityImportError({ message: error.message, stage: "provider-import-automation" }),
			),
		),
	);
	if (payload.entryEventSchemaSlug !== undefined) {
		yield* measureImportPhase(
			"entry-event",
			recordEntryEvent(payload, entity.id, payload.entryEventSchemaSlug, context),
		);
	}
	return entity;
});

export const runEntityImportJob = Effect.fn("EntityImportJob")(function* (
	payload: ProviderEntityImportWorkflowPayload,
	context: JobContext,
) {
	yield* Effect.annotateCurrentSpan({
		executionId: context.id,
		providerId: payload.providerId,
		externalId: payload.externalId,
		entitySchemaSlug: payload.entitySchemaSlug,
		...(payload.entityScope.userId ? { userId: payload.entityScope.userId } : {}),
	});
	yield* recordProviderImportBodyStarted;
	const outcome = yield* runImportPhases(payload, context).pipe(
		Effect.onExit((exit) =>
			Effect.andThen(
				recordProviderImportBodySettled,
				exit._tag === "Success"
					? recordProviderImportBodyOutcome({ outcome: "success", failureStage: "none" })
					: Option.match(Cause.findErrorOption(exit.cause), {
							onNone: () => Effect.void,
							onSome: (error) =>
								recordProviderImportBodyOutcome({ outcome: "failure", failureStage: error.stage }),
						}),
			),
		),
		Effect.map((entity): EntityImportOutcome => ({ entity, _tag: "completed" })),
		Effect.catchTag("EntityImportError", (error) =>
			Effect.succeed<EntityImportOutcome>({
				_tag: "failed",
				stage: error.stage,
				message: error.message,
			}),
		),
	);
	yield* storeEntityImportOutcome(context.id, outcome);
	yield* (yield* ScriptExecutionService).releaseWorkflowRegistration(context.id);
	yield* (yield* WorkflowExecutionNotifications).publish(entityImportIdentity(context.id));
});

export const EntityImportJobLive = registerSandboxJobHandler(EntityImportJob, runEntityImportJob);

/** Queues behind any single import a person asked for, because a bulk import is not waiting on a screen. */
const WORKFLOW_IMPORT_PRIORITY = 1_000;

/** A workflow's durable wait for an import: it queues the job once and wakes when the job settles. */
export const awaitEntityImport = Effect.fn("awaitEntityImport")(function* (
	payload: ProviderEntityImportWorkflowPayload,
) {
	const failure = (error: { readonly message: string }) =>
		new EntityImportError({ stage: "population", message: error.message });
	const admission = yield* makeAccountAdmission;
	const executionId = payload.executionId;
	yield* awaitJob(EntityImportJob, payload, {
		id: executionId,
		userId: payload.entityScope.userId,
		admit: admission.admitAccount(payload.entityScope.userId),
		priority: WORKFLOW_IMPORT_PRIORITY + LANE_PRIORITY[payload.command.causation.lane],
	}).pipe(Effect.mapError(failure));
	const outcome = yield* makeActivity({
		error: EntityImportError,
		success: EntityImportOutcome,
		name: `entity-import-outcome-${executionId}`,
		execute: storedEntityImportOutcome(executionId, CANCELLED).pipe(Effect.mapError(failure)),
	});
	if (outcome._tag === "completed") {
		return outcome.entity;
	}
	return yield* new EntityImportError(
		outcome._tag === "failed"
			? { stage: outcome.stage, message: outcome.message }
			: { stage: "population", message: "Entity import was cancelled" },
	);
});
