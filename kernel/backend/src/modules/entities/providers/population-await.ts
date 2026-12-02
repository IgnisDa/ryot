import { SandboxRunError, toSandboxRunError } from "@ryot-app/contract/errors";
import { ListedEntity } from "@ryot-app/contract/modules/entities/schemas";
import { EntityId } from "@ryot-app/contract/schema/brands";
import { Duration, Effect } from "effect";

import { EnrichmentRequests } from "#modules/entities/enrichment/requests";
import { EntitiesRepository } from "#modules/entities/repository";
import { DatabaseSession } from "#platform/db/session";
import { makeJobKind } from "#platform/jobs/queue";
import { registerJobHandler } from "#platform/jobs/worker";
import { awaitJob } from "#platform/workflow/await-job";
import { makeActivity } from "#platform/workflow/scope";

import { admitPopulation } from "./population-admission";
import { ProviderEntityPopulationPayload } from "./population-job";

export const readEntityPopulation = Effect.fn("readEntityPopulation")(function* (
	requestId: string,
) {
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

/** Asks for a population once, then reads the request's outcome until it settles. */
export const awaitPopulationRequest = Effect.fnUntraced(function* (
	payload: ProviderEntityPopulationPayload,
) {
	const session = yield* DatabaseSession;
	yield* session
		.transaction(admitPopulation(payload))
		.pipe(Effect.mapError((error) => toSandboxRunError(error, "infrastructure")));
	for (let observation = 0; ; observation += 1) {
		const entity = yield* readEntityPopulation(payload.executionId);
		if (entity !== null) {
			return entity;
		}
		yield* Effect.sleep(Duration.millis(Math.min(100 * 2 ** observation, 2_000)));
	}
});

/** Settles once the population request does, whatever its outcome; the waiting workflow reads that outcome. */
export const EntityPopulationWaitJob = makeJobKind("entity-population-wait", {
	concurrency: 16,
	payload: ProviderEntityPopulationPayload,
});

export const EntityPopulationWaitJobLive = registerJobHandler(EntityPopulationWaitJob, (payload) =>
	awaitPopulationRequest(payload).pipe(Effect.catchTag("SandboxRunError", () => Effect.void)),
);

/** A workflow's durable wait for a population: a job settles with the request, then the workflow reads its outcome. */
export const awaitEntityPopulation = Effect.fn("awaitEntityPopulation")(function* (
	payload: ProviderEntityPopulationPayload,
) {
	const account = payload.command.accountUserId;
	yield* awaitJob(EntityPopulationWaitJob, payload, {
		id: payload.executionId,
		priority: payload.command.causation.lane === "interactive" ? 0 : 1,
		...(account === null ? {} : { userId: account }),
	}).pipe(
		Effect.mapError(
			(error) => new SandboxRunError({ kind: "infrastructure", message: error.message }),
		),
	);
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
	});
});
