import { SandboxRunError, toSandboxRunError } from "@ryot-io/contract/errors";
import { ListedEntity } from "@ryot-io/contract/modules/entities/schemas";
import { EntityId } from "@ryot-io/contract/schema/brands";
import { Effect } from "effect";

import {
	enrichmentRequestIdentity,
	EnrichmentRequests,
} from "#modules/entities/enrichment/requests";
import { EntitiesRepository } from "#modules/entities/repository";
import { DatabaseSession } from "#platform/db/session";
import { awaitCompletion } from "#platform/workflow/await-job";
import { awaitWorkflowSettled } from "#platform/workflow/execution-notifications";
import { makeActivity } from "#platform/workflow/scope";

import { admitPopulation } from "./population-admission";
import type { ProviderEntityPopulationPayload } from "./population-job";

const readEntityPopulation = Effect.fn("readEntityPopulation")(function* (requestId: string) {
	const requests = yield* EnrichmentRequests;
	const repository = yield* EntitiesRepository;
	const own = yield* requests.get(requestId);
	const row = own?.joinedTo ? yield* requests.get(own.joinedTo) : own;
	if (!row || row.state === "failed" || row.state === "cancelled") {
		return yield* new SandboxRunError({
			message: "Provider population failed",
			kind: row?.failureKind ?? "infrastructure",
		});
	}
	if (row.state !== "succeeded" || row.entityId === null) {
		return null;
	}
	const found = yield* repository.getById(EntityId.make(row.entityId));
	if (!found) {
		return yield* new SandboxRunError({
			kind: "invalid-input",
			message: "Populated provider entity is unavailable",
		});
	}
	return found;
});

/** Asks for a population once from a job, then waits for its request to settle. */
export const awaitPopulationRequest = Effect.fnUntraced(function* (
	payload: ProviderEntityPopulationPayload,
) {
	const session = yield* DatabaseSession;
	yield* session
		.transaction(admitPopulation(payload))
		.pipe(Effect.mapError((error) => toSandboxRunError(error, "infrastructure")));
	return yield* awaitWorkflowSettled({
		backstop: "1 minute",
		isSettled: (entity) => entity !== null,
		read: readEntityPopulation(payload.executionId),
		identities: [enrichmentRequestIdentity(payload.executionId)],
	}).pipe(
		Effect.filterOrElse(
			(entity) => entity !== null,
			() => Effect.die("Provider population wait ended unsettled"),
		),
	);
});

/**
 * A workflow's durable wait for a population: the request completes the workflow's deferred when it
 * settles, whatever its outcome, and the workflow then reads that outcome.
 */
export const awaitEntityPopulation = Effect.fn("awaitEntityPopulation")(function* (
	payload: ProviderEntityPopulationPayload,
) {
	const session = yield* DatabaseSession;
	yield* awaitCompletion(`population/${payload.executionId}`, (completes) =>
		session.transaction(admitPopulation(payload, { completes })),
	).pipe(Effect.mapError((error) => toSandboxRunError(error, "infrastructure")));
	return yield* makeActivity({
		success: ListedEntity,
		error: SandboxRunError,
		name: `population-result-${payload.executionId}`,
		execute: readEntityPopulation(payload.executionId).pipe(
			Effect.filterOrFail(
				(entity) => entity !== null,
				() =>
					new SandboxRunError({
						kind: "infrastructure",
						message: "Provider population settled without an entity",
					}),
			),
			Effect.mapError((error) => toSandboxRunError(error, "infrastructure")),
		),
	}).pipe(Effect.result);
});
