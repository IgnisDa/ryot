import { SandboxRunError, toSandboxRunError } from "@ryot-app/contract/errors";
import { EntityId, UserId } from "@ryot-app/contract/schema/brands";
import { Cause, Context, Effect, Layer } from "effect";

import { publishEntityUpdated } from "#modules/live-updates/publish";
import { AccountAdmission } from "#modules/mutations/account-admission";
import { DatabaseSession } from "#platform/db/session";
import { DeferredCompletions } from "#platform/jobs/completion";
import { settledNotificationStatement } from "#platform/workflow/execution-notifications";

import {
	type EnrichmentRequestInput,
	type EnrichmentRequestPatch,
	EnrichmentRequestsRepository,
	type SettledEnrichmentRequest,
} from "./repository";

/** Waiters outside a workflow listen under this identity for the request to settle. */
export const enrichmentRequestIdentity = (id: string) => ({
	executionId: id,
	workflowName: "entity-enrichment-request",
});

const terminalStates: ReadonlySet<string> = new Set(["failed", "succeeded", "cancelled"]);

export class EnrichmentRequests extends Context.Service<EnrichmentRequests>()(
	"@ryot-app/kernel-backend/modules/entities/enrichment/requests/EnrichmentRequests",
	{
		make: Effect.gen(function* () {
			const repository = yield* EnrichmentRequestsRepository;
			const session = yield* DatabaseSession;
			const admission = yield* AccountAdmission.make;
			const completions = yield* DeferredCompletions;
			// Waiters hear of a settlement in the transaction that records it: a waiting workflow's
			// deferred completes, and other waiters are notified when it commits.
			const settled = (rows: ReadonlyArray<SettledEnrichmentRequest>) =>
				Effect.forEach(
					rows,
					(row) =>
						Effect.andThen(
							row.completes === null ? Effect.void : completions.complete(row.completes, null),
							session.run((db) =>
								db.execute(settledNotificationStatement(enrichmentRequestIdentity(row.id))),
							),
						),
					{ discard: true },
				);
			const publish = Effect.fnUntraced(function* (
				row: Effect.Success<ReturnType<typeof repository.get>>,
			) {
				if (row?.entityId && row.requesterUserId) {
					yield* publishEntityUpdated(EntityId.make(row.entityId), "enrichment-updated", [
						UserId.make(row.requesterUserId),
					]).pipe(
						Effect.catchCauseIf(
							(cause) => !Cause.hasInterruptsOnly(cause),
							(cause) => Effect.logWarning("enrichment update publication failed", cause),
						),
					);
				}
			});
			const ensure = Effect.fn("EnrichmentRequests.ensure")(
				function* (input: EnrichmentRequestInput) {
					const admit = Effect.gen(function* () {
						if (input.requester) {
							yield* session.acquireUserWriteLock(input.requester);
							yield* admission.admitAccount(input.requester);
						}
						const { row, cancelled } = yield* repository.ensure(input);
						yield* settled(cancelled);
						const owner = row?.joinedTo ? yield* repository.get(row.joinedTo) : row;
						// A request that settled, or joined settled work, is settled for its waiter already.
						if (
							input.completes !== undefined &&
							((row && terminalStates.has(row.state)) || (owner && terminalStates.has(owner.state)))
						) {
							yield* completions.complete(input.completes, null);
						}
						return row;
					});
					const row = yield* (yield* session.isTransactionActive)
						? admit
						: session.transaction(admit);
					if (!row) {
						return yield* new SandboxRunError({
							kind: "infrastructure",
							message: "Enrichment request admission returned no row",
						});
					}
					if (
						row.providerId !== input.providerId ||
						row.externalId !== input.externalId ||
						row.pluginId !== input.pluginId ||
						row.entitySchemaSlug !== input.entitySchemaSlug ||
						row.requesterUserId !== input.requester ||
						row.operation !== input.operation ||
						row.language !== input.language ||
						row.scopeUserId !== input.scopeUserId ||
						(row.id === input.id &&
							input.inputHash !== undefined &&
							row.inputHash !== input.inputHash)
					) {
						return yield* new SandboxRunError({
							kind: "invalid-input",
							message: "Enrichment request identity was reused for another target",
						});
					}
					return row;
				},
				Effect.mapError((error) => toSandboxRunError(error, "infrastructure")),
			);
			const update = Effect.fn("EnrichmentRequests.update")(
				function* (id: string, patch: EnrichmentRequestPatch) {
					const settle = Effect.gen(function* () {
						const rows = [yield* repository.update(id, patch)];
						for (const follower of yield* repository.followers(id)) {
							rows.push(yield* repository.update(follower.id, patch));
						}
						for (const row of rows) {
							yield* publish(row);
						}
						if (terminalStates.has(patch.state)) {
							yield* settled(rows.filter((row) => row !== null));
						}
					});
					yield* (yield* session.isTransactionActive) ? settle : session.transaction(settle);
				},
				Effect.mapError((error) => toSandboxRunError(error, "infrastructure")),
			);
			const attachEntity = Effect.fn("EnrichmentRequests.attachEntity")(
				(id: string, entityId: EntityId) =>
					repository
						.attachEntity(id, entityId)
						.pipe(Effect.mapError((error) => toSandboxRunError(error, "infrastructure"))),
			);
			return {
				ensure,
				update,
				attachEntity,
				get: repository.get,
				prune: repository.prune,
				latest: repository.latest,
				account: repository.account,
				lockTarget: repository.lockTarget,
				requesterIds: repository.requesterIds,
				ownsPopulation: repository.ownsPopulation,
				recordBaseCheck: repository.recordBaseCheck,
				latestTranslation: repository.latestTranslation,
				/** Runs in the transaction that deletes the account. */
				cancelForAccount: (userId: UserId) =>
					repository.cancelForAccount(userId).pipe(Effect.flatMap(settled)),
				/** Runs in the transaction that deletes the entities. */
				cancelForEntities: (entityIds: ReadonlyArray<EntityId>) =>
					entityIds.length === 0
						? Effect.void
						: repository.cancelForEntities(entityIds).pipe(Effect.flatMap(settled)),
				failOrphaned: (limit: number) =>
					session.transaction(
						Effect.gen(function* () {
							const rows = yield* repository.failOrphaned(limit);
							yield* settled(rows);
							for (const row of rows) {
								if (row.entity_id !== null && row.requester_user_id !== null) {
									yield* publishEntityUpdated(EntityId.make(row.entity_id), "enrichment-updated", [
										UserId.make(row.requester_user_id),
									]);
								}
							}
						}),
					),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(EnrichmentRequestsRepository.layer),
	);
}
