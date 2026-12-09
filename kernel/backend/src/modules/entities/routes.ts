import { CurrentUser } from "@ryot-io/contract/auth-middleware";
import { AppContract } from "@ryot-io/contract/contract";
import { DbError, dieOnDbError } from "@ryot-io/contract/errors";
import { PolicyFailure } from "@ryot-io/contract/modules/changes/policies";
import {
	EntityBadRequest,
	EntityNotFound,
	EntityStale,
} from "@ryot-io/contract/modules/entities/schemas";
import { Effect, Schema } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { apiLifecycleCommand } from "#modules/automations/lifecycle/api-command";
import type { CommitConflict } from "#modules/changes/conflict";
import { savedEntity } from "#modules/changes/receipts";
import { ChangeSets } from "#modules/changes/service";
import { requireOpenSubmission } from "#modules/mutations/submission-window";

import { EntityEditorService } from "./editor/service";
import { EntityPopulation } from "./populate";
import { EntityEnrichmentService } from "./providers/enrichment";

const isRouteFailure = Schema.is(
	Schema.Union([DbError, PolicyFailure, EntityBadRequest, EntityNotFound, EntityStale]),
);

const entityConflict = ({
	reason,
}: CommitConflict): Effect.Effect<never, EntityStale | EntityNotFound | EntityBadRequest> => {
	if (reason.code === "entity-stale") {
		return Effect.fail(new EntityStale({ reason }));
	}
	if (reason.code === "entity-not-found") {
		const [entityId] = reason.entityIds;
		return Effect.fail(new EntityNotFound({ reason: { entityId, code: reason.code } }));
	}
	return Effect.fail(new EntityBadRequest({ reason: { code: "mutation-conflict" } }));
};

export const EntitiesRoutesLive = HttpApiBuilder.group(AppContract, "entities", (handlers) =>
	handlers
		.handle("create", ({ payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				if (payload.providerId !== undefined) {
					return yield* new EntityBadRequest({ reason: { code: "provider-owned" } });
				}
				if (payload.entitySchema.owner.kind === "kernel") {
					return yield* new EntityBadRequest({ reason: { code: "kernel-owned-schema" } });
				}
				if (payload.externalId !== undefined) {
					return yield* new EntityBadRequest({
						reason: { code: "incomplete-provenance", fields: ["externalId", "providerId"] },
					});
				}
				const result = yield* (yield* ChangeSets).commit(
					{
						entity: {
							name: payload.name,
							target: { kind: "create" },
							properties: payload.properties,
							entitySchemaSlug: payload.entitySchema.slug,
						},
					},
					yield* apiLifecycleCommand(user, "entity"),
					{
						writer: {
							kind: "kernel",
							actorUserId: user.id,
							scopeUserId: user.id,
							owner: payload.entitySchema.owner,
						},
					},
				);
				return { entity: yield* savedEntity(result) };
			}).pipe(
				Effect.catchTag("CommitConflict", entityConflict),
				Effect.catchIf((error) => !isRouteFailure(error), Effect.die),
				dieOnDbError,
			),
		)
		.handle("saveEditor", ({ payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const editor = yield* EntityEditorService;
				yield* requireOpenSubmission(payload.submittedAt);
				return yield* editor
					.submit({ userId: user.id, request: payload, accountUserId: user.id })
					.pipe(dieOnDbError);
			}),
		)
		.handle("populate", ({ payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const population = yield* EntityPopulation;
				yield* population
					.request(
						{
							userId: user.id,
							accountUserId: user.id,
							preferredLanguage: user.preferences.contentLanguage,
						},
						payload,
					)
					.pipe(Effect.orDie);
			}),
		)
		.handle("requestEnrichment", ({ params, payload }) =>
			Effect.gen(function* () {
				const enrichment = yield* EntityEnrichmentService;
				return yield* enrichment
					.request({ ...payload, user: yield* CurrentUser, entityId: params.entityId })
					.pipe(dieOnDbError);
			}),
		),
);
